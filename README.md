# Night Watch: real-time fraud-rule engine

Byte City AI Hackathon (RUET CSE Fest 2K27), Mission 01.

Night Watch is an HTTP service that receives a bank's event stream (logins, transfers, card payments,
rule updates and so on). For every event it returns the one correct decision. It keeps a ledger for each
simulated night, puts out-of-order, duplicate and lost deliveries back in order, and enforces fraud rules
that the risk desk writes in plain English. An LLM compiles those rules into an exact condition language.

## API

| Method | Path | Purpose |
|---|---|---|
| GET | `/health` | `{"status":"ok"}` |
| POST | `/decide` | one event in, one decision out (`APPROVE` / `HOLD` / `DECLINE` / `ACK`, or `{"error": CODE}`) |

## How it works

```
POST /decide
  └─ controller   parse raw body (MALFORMED_JSON) → validator (400 codes)
      └─ sequencer   per-night ordering: buffer early events, replay duplicates,
                     give up a missing seq after gap_timeout_ms (late copy → 409 STALE_SEQ)
          └─ pipeline    bank mechanics: money in → frozen → funds → rule engine →
                         hold capacity → freeze → apply money effect
              ├─ ruleEngine   priority order, stop flag, strict operators, missing-fact semantics
              ├─ facts        event fields, built-in facts, ~45 history features (one table)
              └─ ruleCompiler English rule → JSON condition via Gemini, validated, cached
```

- **State** is kept in memory, one `Session` per night. Node runs one event at a time, so concurrent
  withdrawals can never overdraw an account.
- **Rule compilation**: each rule text is sent to Gemini with the full keyword table and the desk's
  speaking conventions. The JSON answer is schema-checked, and a failed attempt is retried on a fallback
  model. Results are cached by exact text, in memory and in Neon Postgres, so the same text always gives
  the same rule. A rule that cannot be compiled is skipped, and the ruleset is still acknowledged.
- **Folders**: `routes/` → `controllers/` → `services/` (logic), with `models/` (session state, cache
  table), `db/`, `config/`, `constants/`, `utils/`.

## Setup

Requirements: Node.js 20+.

```bash
cd server
npm ci
cp .env.example .env      # then fill in the values
npm start                 # http://localhost:3000
```

| Variable | Required | Meaning |
|---|---|---|
| `GEMINI_API_KEY` | yes | Google Gemini API key, used to compile rules |
| `DATABASE_URL` | no | Postgres (Neon) URL for the persistent compile cache |
| `GEMINI_MODEL` | no | default `gemini-2.5-flash` |
| `GEMINI_FALLBACK_MODEL` | no | default `gemini-3.5-flash-lite` |
| `PORT` | no | default `3000` |

### Tests

```bash
npm test                                  # scenario tests (no LLM needed)
npm start & npm run replay                # replays test/nights/*.json against localhost:3000
node scripts/replay.js https://<deployed-url>   # same, against a deployment
```

### Deployment (Render)

Web Service with Root Directory `server`, Build Command `npm ci`, Start Command `npm start`, Health
Check Path `/health`, and environment variables as above. Use a single instance with autoscaling off,
because nights are kept in memory.

## Tech stack

- Node.js 24, Express 5
- Google Gemini API (`gemini-2.5-flash`, fallback `gemini-3.5-flash-lite`) for rule compilation
- Neon serverless Postgres (`pg`) for the compile cache
- Render for hosting

## AI tools used

- **Claude Code** (Anthropic, Claude Opus 5.5): coding assistant for design, implementation and tests.
- **Google Gemini API**: runtime compiler that turns the risk desk's English rules into the rule
  language.

## Credits

Open-source libraries: [Express](https://expressjs.com/) (MIT), [node-postgres `pg`](https://node-postgres.com/)
(MIT), [dotenv](https://github.com/motdotla/dotenv) (BSD-2-Clause). The problem, rule language and
Night 0 sample come from the organisers of Byte City, RUET CSE Fest 2K27.
