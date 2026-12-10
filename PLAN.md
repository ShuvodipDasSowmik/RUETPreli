# Night Watch: build plan

Real-time fraud-rule engine. Two endpoints: `GET /health` and `POST /decide`.
Rules arrive as English text and are compiled to a JSON condition tree. Each event is processed
**in seq order per session**, and the service returns the single correct response.

## 1. Architecture

```
server/src/
├── index.js / app.js            bootstrap; raw-body JSON parsing (MALFORMED_JSON control)
├── config/                      env: PORT, DATABASE_URL, LLM key
├── routes/                      healthRoutes, decideRoutes
├── controllers/decideController parse → validate → hand to session sequencer → send status+body
├── models/
│   ├── Session.js               one night: config, accounts, ruleset, history, responses, holds, frozen set
│   └── sessionStore.js          Map<session_id, Session> (in memory)
├── services/
│   ├── validator.js             400 errors: MISSING_FIELD / INVALID_FIELD / UNKNOWN_TYPE / ...
│   ├── sequencer.js             ordering, duplicates, gap timeout, STALE_SEQ, PAYLOAD_MISMATCH
│   ├── pipeline.js              bank mechanics, steps 1–7 (§10.2), verdicts, freeze
│   ├── ruleEngine.js            evaluate compiled rules: priority order, stop, operators, missing semantics
│   ├── facts.js                 built-in facts + every f.* feature (table-driven)
│   └── ruleCompiler.js          English → compiled rule (LLM), schema-checked, cached
├── db/                          Neon: compile cache only (text → compiled JSON)
└── utils/                       time (Dhaka clock), deepEqual, ApiError
scripts/replay.js                replays Night_Watch_Night_0.json + our own test nights, diffs responses
```

**State lives in memory** (a single Node process). Every night is short and isolated, and it needs
sub-millisecond access. Node is single-threaded, so if each event is processed synchronously, rush-hour
races on balances can't happen. Neon only stores the rule-compile cache, so compiled rules stay
deterministic across restarts.

## 2. Request flow (`POST /decide`)

1. **Parse**: read the raw body; if it's not JSON or not an object → `400 MALFORMED_JSON`.
2. **Validate** (stateless + session/account lookups) → `400` errors. An invalid event changes nothing
   and is not stored.
   Order: missing envelope → `UNKNOWN_TYPE` → `UNKNOWN_SESSION` (except SESSION_START) → missing/null
   fields → invalid types/enums/timestamps/amount → `UNKNOWN_ACCOUNT` (account_id, and the INTERNAL
   counterparty).
3. **Sequence** (per session):
   - seq already answered: same payload → replay the stored response (status + body); different
     payload → `409 PAYLOAD_MISMATCH`.
   - seq already given up, or below the processed frontier → `409 STALE_SEQ`.
   - seq still pending (duplicate in flight) → wait on the same promise.
   - Otherwise buffer it. Process `next` while it's present. If something is buffered but `next` is
     missing, start a `gap_timeout_ms` timer; when it fires, give up `next` (mark it skipped) and continue.
   - The HTTP response resolves when its event is processed (well under 8 s).
4. **Process** (pipeline below), store the response under seq, and append the event to history.

## 3. Pipeline (§10.2)

| Event | Handling |
|---|---|
| SESSION_START | create session, accounts, compile rules → ACK (on compile failure: still ACK, see §5) |
| RULES_UPDATE | compile the new ruleset, replace the live one → ACK |
| SALARY_CREDIT, REMITTANCE_IN | credit (even if frozen) → `APPROVE ["NONE"]`, balance_after |
| TRANSFER, MFS_CASHOUT, CARD_TXN, BILL_PAY | steps 2–7 below |
| ANALYST_VERDICT | settle an open HOLD (FRAUD → release, LEGIT → capture + INTERNAL credit); FRAUD on a TRANSFER marks the payee as confirmed fraud → ACK |
| everything else | ACK (stored in history for features) |

Money-out steps:
2. account frozen → `DECLINE ["ACCOUNT_FROZEN"]`;
3. available < amount → `DECLINE ["INSUFFICIENT_FUNDS"]`;
4. rule engine;
5. HOLD with this Dhaka hour's capacity already used → `APPROVE ["HOLD_CAPACITY_EXCEEDED"]`
   (matched_rules kept);
6. final DECLINE and any matched DECLINE rule has freeze → `actions:[FREEZE]` + freeze the account;
7. apply: APPROVE debits (INTERNAL credits the receiver at once), HOLD reserves, DECLINE does nothing.
   `balance_after` = available balance.

Response: `decision, reason_codes, matched_rules, actions, balance_after (money events), facts
(events that reached the engine), explanation (money events)`.

## 4. Rule engine and facts

- Enabled rules sorted by (priority asc, id by code point). Evaluate in order; record each match;
  stop after a matching rule with `stop: true`.
- Operators: eq/neq (strict type, `false` if missing or type mismatch, **including neq/not_in**),
  gt/gte/lt/lte (numbers only, booleans aren't numbers), in/not_in, contains_any (NFC + lowercase,
  `""` matches any string), is_missing. Empty `all` = true, empty `any` = false.
- Facts: `event.<path>`, the 8 built-ins, ~40 `f.*` features computed from history (all processed
  events in seq order, whatever decision they got). Window `[t−W, t]` inclusive; respect "current
  counts / doesn't count"; distinct counts are type-sensitive. Unknown keyword → missing.
- `facts` in the response = every non-`event.*` keyword read by an enabled rule of the live ruleset,
  with `null` when missing.

## 5. Rule compiler (the AI part)

- Each rule's `text` is compiled with an LLM (temperature 0). The prompt holds the full keyword table,
  the §1.7 speaking conventions and the Night 0 example; output is JSON `{when, then, stop}`.
- The output is validated (known ops, value types, decision and reason enums, freeze only on DECLINE).
  On invalid output we retry once.
- All rules of a ruleset compile in parallel, which keeps it under the 8 s limit. Results are cached
  by exact text, in memory and in Neon.
- We **never send 422**: the expected answer is always ACK. If one rule fails, we drop that rule and
  still ACK.

## 6. Open interpretation points (decided, flagged for review)

- **Several rules match without stop**: final decision = most severe (DECLINE > HOLD > APPROVE).
  `reason_codes` = reasons of matched rules in evaluation order, deduplicated, without NONE
  (`["NONE"]` if empty). No rule matched → `[default.reason]`. The spec doesn't say this explicitly.
- Duplicate detection compares the payload **without `received_at`**.
- Gap timer starts when a later seq is waiting and the next seq is missing.

## 7. Timeline (now → 10:00 PM)

| By | Milestone |
|---|---|
| 6:45 | new GitHub repo; skeleton; validator; sequencer; pipeline with the default-only ruleset; deploy to Render |
| 7:30 | rule engine + all facts/features; unit tests for features |
| 8:15 | LLM compiler + cache; Night 0 replay passes |
| 9:00 | our own test nights: out-of-order, duplicates, gaps, rush concurrency, verdicts, freeze, hold capacity, validation errors |
| 9:30 | README (setup, stack, AI tools, credits), final deploy, smoke test the live URL |
| 9:45 | **submit** (URL, repo, commit hash, explanation video), auto-deploy OFF |
