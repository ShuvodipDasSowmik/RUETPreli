# Night Watch: real-time fraud-rule engine

**Byte City AI Hackathon, RUET CSE Fest 2K27, Mission 01 (online preliminary)**

Live service: `https://ruetpreli.onrender.com`

Night Watch is Byte City Bank's real-time rule engine. The grader streams the events of many simulated
banking nights to it: logins, SIM swaps, transfers, card payments, cash-outs, analyst verdicts and rule
updates. For every event the service returns the one correct response. It keeps every account's balance,
holds and freezes, and it puts out-of-order, duplicate and lost deliveries back in order. It also enforces
the bank's fraud rules, which arrive as plain English and can be replaced in the middle of a night.

An LLM translates each English rule into an exact rule language. If the LLM cannot compile a rule at
all, a deterministic hand-written parser compiles it instead, so no rule is lost while the LLM is
unavailable. Everything else (ordering, the ledger, features, the rule engine and validation) is
deterministic code.

---

## Contents

1. [API](#api)
2. [Architecture](#architecture)
3. [How the LLM is used](#how-the-llm-is-used)
4. [Why a persistent Postgres database, and running without it](#why-a-persistent-postgres-database-and-running-without-it)
5. [Key design decisions](#key-design-decisions)
6. [Project structure](#project-structure)
7. [Setup](#setup)
8. [Testing](#testing)
9. [Deployment](#deployment)
10. [Tech stack](#tech-stack)
11. [AI tools used](#ai-tools-used)
12. [Credits](#credits)
13. [Team](#team)

---

## API

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/health` | Returns `{"status":"ok"}` with HTTP 200. |
| `POST` | `/decide` | One event in (JSON), one response out. Every event type uses this route. |

Quick health check:

```bash
curl http://localhost:3000/health
```

A successful response is HTTP 200:

```json
{
  "decision": "HOLD",
  "reason_codes": ["ACCOUNT_TAKEOVER"],
  "matched_rules": ["R-ATO-03"],
  "actions": [],
  "balance_after": 65000,
  "facts": { "f.mins_since_sim_swap": 15, "counterparty.is_new": true, "f.failed_logins_45m": 2 },
  "explanation": "HOLD by R-ATO-03 (ACCOUNT_TAKEOVER); facts: ..."
}
```

Errors are `{"error": "<CODE>"}`:
- **400:** `MALFORMED_JSON`, `MISSING_FIELD`, `INVALID_FIELD`, `UNKNOWN_TYPE`, `UNKNOWN_SESSION`, `UNKNOWN_ACCOUNT`.
- **409:** `PAYLOAD_MISMATCH`, `STALE_SEQ`.

The service never answers `422`: see [Key design decisions](#key-design-decisions).

---

## Architecture

```
POST /decide
  └─ decideController     parse the raw body (MALFORMED_JSON), then validate (400 codes)
      └─ sequencer        per-night ordering: buffer early events, replay duplicates,
         │                give up a missing seq after gap_timeout_ms (late copy → 409 STALE_SEQ)
         └─ pipeline      bank mechanics, Problem Statement §10.2:
             │            money in → frozen? → funds? → rule engine → hold capacity → freeze → apply
             ├─ ruleEngine     priority/id order, stop flag, strict operators, missing-fact rules
             ├─ facts          event fields, 8 built-in facts, ~45 history features (one table)
             └─ ruleCompiler   English rule → JSON rule (Gemini) → validated → cached
                 │                                                   ├─ memory (always)
                 │                                                   └─ Neon Postgres (optional)
                 └─ handParser   fallback when every Gemini attempt fails (deterministic, no LLM)
```

- **State per night** lives in memory as one `Session` object per `session_id`: accounts, the live
  compiled ruleset, history, stored responses, open holds, hourly hold counts, frozen accounts and
  confirmed-fraud payees.
- **Concurrency:** Node.js runs JavaScript on one thread, and each event is processed in a single
  synchronous step. Two withdrawals on the same account therefore can never interleave, and a rush of
  requests can't overdraw an account, with no locks needed.
- **Ordering:** the sequencer processes `seq` *k* only after *k−1* has been processed or given up. The
  HTTP response for an early event is held until its turn comes, well within the 8 s limit.

---

## How the LLM is used

### Its role

The LLM does **one job: translating the risk desk's English rule texts into the rule language** defined
in *Night Watch Rule Language* §1. It never sees a transaction and never makes a decision. Every
decision comes from the deterministic rule engine, running the compiled rule against facts computed by
our code.

```
"If the customer's SIM was swapped 60 minutes ago or less, and it's a transfer to a payee they
 have never paid before, and on top of both of those either the amount is 50000 Taka or more or
 the account has already sent 1 or more outgoing payments (...) in the 10 minutes before this one,
 then decline it as an account takeover, freeze the account, and don't check any further rules."
                                          │  Gemini
                                          ▼
{ "when": { "all": [
    { "fact": "f.mins_since_sim_swap", "op": "lte", "value": 60 },
    { "fact": "counterparty.is_new",   "op": "eq",  "value": true },
    { "any": [ { "fact": "event.amount",    "op": "gte", "value": 50000 },
               { "fact": "f.out_count_10m", "op": "gte", "value": 1 } ] } ] },
  "then": { "decision": "DECLINE", "reason": "ACCOUNT_TAKEOVER", "freeze": true },
  "stop": true }
```

### When it is called

- Only for `SESSION_START` (the night's first ruleset) and `RULES_UPDATE` (a replacement ruleset).
- Only for **enabled** rules. Disabled rules are skipped entirely.
- Only for texts it has **never seen before**. Every compiled text is cached, so a ruleset reused across
  many nights costs one LLM call per rule in total.
- One call per rule, all rules of a ruleset **in parallel**.

### Where it is in the code

| File | Responsibility |
|---|---|
| [`server/src/services/compiler/prompt.js`](server/src/services/compiler/prompt.js) | The system prompt: output schema, operators, how the desk speaks (Rule Language §1.7), the outcome words, the **full keyword table**, and the two Night 0 rules as worked examples. `PROMPT_VERSION` is part of the cache key. |
| [`server/src/services/compiler/gemini.js`](server/src/services/compiler/gemini.js) | Minimal REST client for Gemini `generateContent`: temperature 0, JSON output mode, per-call timeout. No SDK. |
| [`server/src/services/compiler/validateCompiled.js`](server/src/services/compiler/validateCompiled.js) | Checks the LLM's answer before it is trusted: known operators only, the right value type per operator, decision and reason enums, freeze only on `DECLINE`, a depth limit. It also normalises the answer, for example by flattening nested `all`/`any` groups. |
| [`server/src/services/ruleCompiler.js`](server/src/services/ruleCompiler.js) | Orchestration: cache lookup (memory, then Neon), sharing one in-flight call between nights that race on the same text, model rotation and retries within a time budget, and sorting rules by (priority, id). |
| [`server/src/services/compiler/handFallback.js`](server/src/services/compiler/handFallback.js) | The fallback: compiles a rule with the hand-written parser when Gemini cannot, then runs it through the same `validateCompiled` checks. |
| [`server/src/services/compiler/handParser/`](server/src/services/compiler/handParser/) | The hand-written English parser (recursive descent over the desk's wording conventions and the keyword table). No network, no LLM, same output schema. |
| [`server/src/config/index.js`](server/src/config/index.js) | `geminiModels` (the rotation order) and `compileBudgetMs` (5000 ms). |

### Models

Models are tried **in order**. The next one is used when a call is rate-limited (429), overloaded (503),
times out, or returns a rule that fails validation:

| Order | Model | Why |
|---|---|---|
| 1 | `gemini-3.5-flash-lite` | Primary. About 1 s per rule. Compiled 18/18 of our hard rule texts exactly on one run, 17/18 on another (the one difference added a redundant check that changes no decision), and passed all six test nights. |
| 2 | `gemini-2.5-flash` | First fallback. About 1.5 s, 18/18 exact on every run. |
| 3 | `gemini-2.5-flash-lite` | Further fallback; it has its own quota. |
| 4 | `gemini-flash-latest` | Last fallback. |

The order can be changed without code changes through the `GEMINI_MODELS` environment variable.

**Why not a bigger model?** The grader allows **8 s per request**, and a `RULES_UPDATE` must be compiled
inside that window. It may also first wait 1.5 s behind a lost event. We therefore keep a **5 s compile
budget**. We measured `gemini-4-carbon`: it was accurate, but took about 9.2 s per rule, more than the
whole 8 s limit, so every rule update would time out. `gemini-4-argon` is listed by the API but answers
404 (no longer available). The desk's rule texts follow strict wording conventions, so a fast flash
model translates them reliably. Time spent beyond the limit would only lose marks.

### Safeguards

- **Validation:** an answer that does not fit the rule language is rejected and retried, with the error
  message fed back to the model.
- **Time budget:** every attempt has a timeout, keeping about 2 s in reserve so that another model can
  still be tried.
- **Hand-written fallback:** if every Gemini attempt fails (no key, quota used up, outage, timeout or
  only unusable answers), the rule is compiled by the hand-written parser instead of being dropped.
  Fallback results are not cached, so the next ruleset with that text tries Gemini first again.
  Gemini stays primary because it reads unfamiliar wordings better: on 10 rule texts outside the
  desk's usual phrasing, Gemini compiled 10/10 correctly and the hand-written parser alone 2/10.
- **Never 422:** the expected answer to a valid ruleset is always `ACK` (Rule Language §1.8). Only if
  both Gemini and the fallback parser fail is a rule left out; the ruleset is still acknowledged and the
  night continues with the other rules.
- **Determinism:** temperature 0, plus the cache. Once a text is compiled, the same text always gives
  the same rule for the rest of the evaluation.
- **Undefined concepts:** the prompt tells the model to name anything the keyword table doesn't define
  (for example a "risk score") as an `undefined.*` fact. Such a fact always reads as missing, as the
  spec requires.

---

## Why a persistent Postgres database, and running without it

### What is stored

Only the **compiled-rule cache**: one row per distinct rule text.

```sql
CREATE TABLE IF NOT EXISTS rule_cache (
  cache_key   TEXT PRIMARY KEY,    -- sha256(prompt version | rule text)
  rule_text   TEXT NOT NULL,
  compiled    JSONB NOT NULL,      -- the validated compiled rule
  model       TEXT NOT NULL,       -- which model produced it
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
```

**No night state is ever stored in the database.** Balances, holds, history and responses all live in
memory, for speed and for atomic processing.

### Why we use it

The memory cache already guarantees that a text compiles once and is reused while the process runs. The
database protects that guarantee **across a restart**: a crash, or the host moving the instance during
the 48-hour evaluation window.

1. **Same text, same rule.** An LLM can phrase its answer differently on a second call. After a restart,
   texts seen before are loaded from Postgres instead of being sent to the LLM again, so a ruleset never
   changes meaning partway through the evaluation.
2. **No dependence on the LLM for known texts.** If Gemini is slow, rate-limited or down just after a
   restart, every rule already in the cache still works, at memory speed.
3. **Cost and quota.** Each distinct text is paid for once, for the whole evaluation.

### It adds no request latency

The database is **never on the request path**:
- **Read:** once at startup, when every cached row is loaded into memory.
- **Write:** in the background after a new text compiles (fire-and-forget; the request does not wait for it).
- **Lookup during a request:** a memory map, taking microseconds.

### It works without the database

The database is optional. If `DATABASE_URL` is not set, or Neon is unreachable, the server logs
`Rule cache unavailable, continuing without it` and runs normally with the memory cache only. Every
endpoint behaves the same. Our full test suite (six nights, 105 deliveries) passes with the database
switched off. The only thing lost is cache survival across a restart.

---

## Key design decisions

| Decision | Reason |
|---|---|
| Night state in memory, single instance | Each night is short and isolated, and needs fast, atomic updates. Open HTTP responses and gap timers exist only inside the process anyway. Run exactly **one instance**: two would split a night's events between them. |
| Never answer 422 | The expected answer to a valid ruleset is always `ACK`, so a 422 can only lose marks. A rule neither Gemini nor the fallback parser can compile is dropped instead. |
| Gemini first, hand-written parser as fallback | Gemini handles wordings nobody planned for; the hand-written parser keeps rules working when Gemini is unavailable. The parser is not used first because it cannot tell when it has misread an unusual sentence, so a wrong reading would never reach Gemini. |
| A lost `seq` is given up after `gap_timeout_ms` | Every missing `seq` below the lowest waiting event is given up at once, and processing continues. A late copy then gets `409 STALE_SEQ`. |
| Duplicates compare the payload without `received_at` | `received_at` is network delay, not part of the event. Keys are compared in canonical (sorted) order. |
| Several matching rules without a stop | The final decision is the **most severe** (`DECLINE` > `HOLD` > `APPROVE`). `reason_codes` lists the reasons of only those matched rules whose decision is that winning decision, in evaluation order, without duplicates and without `NONE` (as clarified by the organisers). `matched_rules` still lists every matched rule. |
| Features as one table | All ~45 `f.*` features are declared as data in [`facts.js`](server/src/services/facts.js): event types, key, window, whether the current event counts, and how to aggregate. One generic evaluator runs them all, which avoids 45 hand-written functions. |
| No rate limiting | The grader sends bursts of about 30 requests across concurrent nights, and any status other than 200/400/409 fails every check on that event. |

---

## Project structure

```
server/
├── src/
│   ├── index.js                 startup: load the rule cache (optional), then listen
│   ├── app.js                   Express app, routes, 404 and error handlers
│   ├── config/                  environment: port, database URL, Gemini key, models, budget
│   ├── constants/domain.js      event types, enums, money-in / money-out groups
│   ├── routes/                  /health, /decide
│   ├── controllers/             decideController: parse → validate → sequence → respond
│   ├── services/
│   │   ├── validator.js         all 400 error codes
│   │   ├── sequencer.js         ordering, duplicates, gap timeout, STALE_SEQ, PAYLOAD_MISMATCH
│   │   ├── pipeline.js          bank mechanics, holds, verdicts, freeze
│   │   ├── ruleEngine.js        condition evaluation, priority, stop, combining matches
│   │   ├── facts.js             event fields, built-in facts, feature table
│   │   ├── ruleCompiler.js      LLM compile, cache, model rotation
│   │   └── compiler/            prompt, Gemini client, output validation, hand-parser fallback
│   ├── models/                  Session (one night), sessionStore, ruleCacheModel (Postgres)
│   ├── db/                      pg pool, schema.sql, migrate
│   ├── middlewares/             notFound, errorHandler
│   └── utils/                   Dhaka time helpers, canonical JSON, error helpers
├── testcases/                   whole test nights in the organisers' format (+ generator)
├── test/                        scenario tests, compiler test cases
└── scripts/                     replay.js (night replayer), compile-check.js (LLM accuracy)
```

---

## Setup

Requires Node.js 20 or later (developed on Node 24).

```bash
cd server
npm ci
cp .env.example .env        # fill in GEMINI_API_KEY (and DATABASE_URL if you want the persistent cache)
npm start                   # http://localhost:3000 (or `npm run dev` to auto-reload on file changes)
```

| Variable | Required | Meaning |
|---|---|---|
| `GEMINI_API_KEY` | **yes** (recommended) | Google Gemini API key, used to compile rules. Without it every rule is compiled by the hand-written fallback parser. |
| `DATABASE_URL` | no | Postgres connection string (Neon) for the persistent compile cache. Without it the cache lives in memory only. |
| `GEMINI_MODELS` | no | Comma-separated model rotation. Default `gemini-3.5-flash-lite,gemini-2.5-flash,gemini-2.5-flash-lite,gemini-flash-latest`. |
| `COMPILE_BUDGET_MS` | no | Time allowed to compile one ruleset. Default `5000`. |
| `PORT` | no | Default `3000`. |

The `rule_cache` table is created automatically at startup.

---

## Testing

```bash
cd server
npm test                                        # 10 scenario tests + 3 fallback tests (no LLM needed)
npm start  # then, in another terminal (requires GEMINI_API_KEY on the server):
npm run replay                                  # replays every testcases/*.json against localhost:3000
node scripts/replay.js https://<deployed-url>   # the same against a deployment
node scripts/compile-check.js                   # 18 tricky rule texts vs. hand-written answers (calls Gemini)
```

`testcases/` holds whole nights in the organisers' `Night_Watch_Night_0.json` format, with the expected
status and body of every delivery. The replayer sends out-of-order and rush waves concurrently, as the
grader does, and compares every graded field: status, error code, decision, reason codes, matched rules,
actions, balance and each fact.

| File | Deliveries | What it checks |
|---|---|---|
| `night0_official.json` | 7 | the official practice night P-03 |
| `h1_ledger_holds_verdicts.json` | 17 | holds, hourly hold capacity, LEGIT/FRAUD verdicts, INTERNAL credit, freeze, frozen account |
| `h2_delivery.json` | 15 | out-of-order wave, duplicate, payload mismatch, invalid event, lost event + stale late copy |
| `h3_features_rules_update.json` | 13 | history features across a mid-night `RULES_UPDATE`, disabled rule, Bangla `contains_any`, `not`/`in`, `is_missing`, priority tie broken by id, window edges |
| `h4_rush.json` | 27 | 25 concurrent cash-outs against one balance, sent in reverse order |
| `h5_validation.json` | 26 | every 400 code, one problem per event |

The `h*` files are generated by [`testcases/build.js`](server/testcases/build.js). Their expected answers
were **worked out by hand from the specification**, never produced by our engine. Two expectations
depend on our reading of "several matching rules" and are marked `ASSUMPTION` there.

Current results: 105/105 deliveries correct and 13/13 tests. With `GEMINI_API_KEY` unset, so that every
rule goes through the hand-written fallback, all six nights still pass (105/105). On the 18 rule texts, the primary
model compiled 18/18 exactly on one run and 17/18 on another; the one difference adds a redundant
`event.type` check that changes no decision or fact.

---

## Deployment

Hosted on **Render** as a Web Service:

| Setting | Value |
|---|---|
| Root Directory | `server` |
| Build Command | `npm ci` |
| Start Command | `npm start` |
| Health Check Path | `/health` |
| Environment | `GEMINI_API_KEY`, `DATABASE_URL` (optional), `NODE_VERSION=24` |
| Instances | **exactly 1**, autoscaling off (night state is in memory) |

---

## Tech stack

- **Runtime:** Node.js 24, Express 5
- **LLM:** Google Gemini API: `gemini-3.5-flash-lite`, with `gemini-2.5-flash`, `gemini-2.5-flash-lite`
  and `gemini-flash-latest` as fallbacks
- **Database:** Neon serverless Postgres via `pg`, for the compile cache only (optional)
- **Hosting:** Render

## AI tools used

- **Claude Code** (Anthropic, Claude Opus 5.5): coding assistant for reading the specification,
  architecture, implementation, test cases and this README. Every member of the team has reviewed the
  code and can explain it.
- **Google Gemini API**: used at runtime, as described in [How the LLM is used](#how-the-llm-is-used),
  to compile the risk desk's English rules into the rule language.

## Credits

- [Express](https://expressjs.com/) (MIT)
- [node-postgres `pg`](https://node-postgres.com/) (MIT)
- [dotenv](https://github.com/motdotla/dotenv) (BSD-2-Clause)
- The fallback parser in `server/src/services/compiler/handParser/` comes from our team's own
  [byte-city-mission01](https://github.com/Estey144/byte-city-mission01) repository (Shah Kaisarul Islam Estey).
- The problem statement, rule language and the Night 0 sample night (`testcases/night0_official.json`)
  are by the organisers of Byte City, RUET CSE Fest 2K27.

## Team

- Shuvodip Das
- Mohammed Alim Uddin
- Shah Kaisarul Islam Estey
