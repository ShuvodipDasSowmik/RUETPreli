// Scenario tests for the graded behaviours Night 0 does not cover.
// Rules are pre-compiled into the cache, so no LLM call is made.  Run: npm test
process.env.DATABASE_URL = '';

const test = require('node:test');
const assert = require('node:assert/strict');
const app = require('../src/app');
const { primeCache } = require('../src/services/ruleCompiler');

let baseUrl;
let server;
let sessionCounter = 0;

test.before(async () => {
  server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => server.close());

// --- helpers ------------------------------------------------------------------------------------

const BASE_MS = Date.parse('2026-12-10T22:00:00+06:00');
const ts = (minutes) => {
  const d = new Date(BASE_MS + minutes * 60000 + 6 * 3600000);
  return `${d.toISOString().slice(0, 19)}+06:00`;
};

const post = async (body) => {
  const res = await fetch(`${baseUrl}/decide`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
};

const customer = (id) => ({
  id, segment: 'SALARIED', age_band: '26-35', account_age_days: 1000, last_active_days: 1,
  avg_monthly_out: 30000, home_geo: 'Rajshahi',
});

const rule = (id, priority, text, compiled) => {
  primeCache(text, compiled);
  return { id, priority, enabled: true, text };
};

/** Opens a night and returns helpers bound to it. */
const night = async ({ rules = [], balances = { 'A-1': 100000, 'A-2': 0 }, holdCapacity = 5, gapMs = 300 } = {}) => {
  sessionCounter += 1;
  const sessionId = `T-${Date.now()}-${sessionCounter}`;
  const accounts = Object.entries(balances).map(([accountId, balance]) => ({
    account_id: accountId, customer_id: accountId.replace('A-', 'C-'), balance,
  }));
  const start = await post({
    session_id: sessionId, seq: 1, type: 'SESSION_START', ts: ts(0), received_at: ts(0),
    config: {
      night_start: ts(0), night_end: ts(300), hold_capacity_per_hour: holdCapacity,
      gap_timeout_ms: gapMs, accounts,
      rules: { version: 'T', default: { decision: 'APPROVE', reason: 'NONE' }, rules },
    },
  });
  assert.equal(start.status, 200);

  const event = (seq, type, minutes, fields = {}) => ({
    session_id: sessionId, seq, type, ts: ts(minutes), received_at: ts(minutes), ...fields,
  });
  const transfer = (seq, minutes, amount, extra = {}) => event(seq, 'TRANSFER', minutes, {
    customer: customer('C-1'), account_id: 'A-1', amount, rail: 'NPSB', device_id: 'D-1',
    geo: 'Dhaka',
    counterparty: { account_id: 'X-9', bank: 'B', name: 'N', first_seen: null },
    ...extra,
  });
  return { sessionId, event, transfer };
};

// --- validation ---------------------------------------------------------------------------------

test('validation errors', async () => {
  const n = await night();
  const good = n.transfer(2, 1, 100);

  assert.deepEqual(await post('{not json'), { status: 400, body: { error: 'MALFORMED_JSON' } });
  assert.deepEqual(await post('[1,2]'), { status: 400, body: { error: 'MALFORMED_JSON' } });

  const cases = [
    [{ ...good, amount: undefined }, 'MISSING_FIELD'],
    [{ ...good, amount: null }, 'MISSING_FIELD'],
    [{ ...good, amount: 0 }, 'INVALID_FIELD'],
    [{ ...good, amount: 10.5 }, 'INVALID_FIELD'],
    [{ ...good, amount: '100' }, 'INVALID_FIELD'],
    [{ ...good, rail: 'SWIFT' }, 'INVALID_FIELD'],
    [{ ...good, ts: '2026-12-10 22:00:00' }, 'INVALID_FIELD'],
    [{ ...good, type: 'WIRE' }, 'UNKNOWN_TYPE'],
    [{ ...good, session_id: 'NOPE' }, 'UNKNOWN_SESSION'],
    [{ ...good, account_id: 'A-404' }, 'UNKNOWN_ACCOUNT'],
    [{ ...good, rail: 'INTERNAL', counterparty: { ...good.counterparty, account_id: 'A-404' } }, 'UNKNOWN_ACCOUNT'],
    [{ ...good, counterparty: { account_id: 'X-9', bank: 'B', name: 'N' } }, 'MISSING_FIELD'],
  ];
  for (const [event, code] of cases) {
    const res = await post(JSON.parse(JSON.stringify(event)));
    assert.deepEqual(res, { status: 400, body: { error: code } }, code);
  }

  // Invalid events do not take the seq's turn: the valid one still gets processed.
  const ok = await post(good);
  assert.equal(ok.status, 200);
  assert.equal(ok.body.decision, 'APPROVE');
});

// --- ledger -------------------------------------------------------------------------------------

test('money in, insufficient funds, internal transfer', async () => {
  const n = await night({ balances: { 'A-1': 1000, 'A-2': 0 } });
  const credit = await post(n.event(2, 'SALARY_CREDIT', 1, {
    customer: customer('C-1'), account_id: 'A-1', amount: 500, source: 'ACME',
  }));
  assert.equal(credit.body.decision, 'APPROVE');
  assert.equal(credit.body.balance_after, 1500);

  const tooMuch = await post(n.transfer(3, 2, 2000));
  assert.deepEqual(tooMuch.body.reason_codes, ['INSUFFICIENT_FUNDS']);
  assert.equal(tooMuch.body.decision, 'DECLINE');
  assert.equal(tooMuch.body.balance_after, 1500);

  const internal = await post(n.transfer(4, 3, 600, {
    rail: 'INTERNAL', counterparty: { account_id: 'A-2', bank: 'BCB', name: 'Me', first_seen: '2026-01-01' },
  }));
  assert.equal(internal.body.balance_after, 900);
  const other = await post(n.event(5, 'REMITTANCE_IN', 4, {
    customer: customer('C-2'), account_id: 'A-2', amount: 1, source_country: 'MY',
  }));
  assert.equal(other.body.balance_after, 601);
});

// --- rules: severity, stop, freeze --------------------------------------------------------------

test('multiple matches, stop, freeze and frozen account', async () => {
  const big = { fact: 'event.amount', op: 'gte', value: 5000 };
  const n = await night({
    rules: [
      rule('R-B', 20, 'TEST hold big', { when: big, then: { decision: 'HOLD', reason: 'MULE_ACTIVITY' }, stop: false }),
      rule('R-A', 10, 'TEST approve big', { when: big, then: { decision: 'APPROVE', reason: 'NONE' }, stop: false }),
      rule('R-C', 30, 'TEST decline huge', {
        when: { fact: 'event.amount', op: 'gte', value: 50000 },
        then: { decision: 'DECLINE', reason: 'ACCOUNT_TAKEOVER', freeze: true }, stop: true,
      }),
      rule('R-D', 40, 'TEST never reached', { when: { all: [] }, then: { decision: 'HOLD', reason: 'CARD_TESTING' }, stop: true }),
    ],
  });

  const held = await post(n.transfer(2, 1, 6000));
  assert.equal(held.body.decision, 'HOLD');
  assert.deepEqual(held.body.matched_rules, ['R-A', 'R-B', 'R-D']);
  assert.deepEqual(held.body.reason_codes, ['MULE_ACTIVITY', 'CARD_TESTING']);
  assert.equal(held.body.balance_after, 94000);

  const declined = await post(n.transfer(3, 2, 60000));
  assert.equal(declined.body.decision, 'DECLINE');
  assert.deepEqual(declined.body.matched_rules, ['R-A', 'R-B', 'R-C']);
  assert.deepEqual(declined.body.reason_codes, ['ACCOUNT_TAKEOVER']); // only the winning DECLINE's reason
  assert.deepEqual(declined.body.actions, [{ type: 'FREEZE', account_id: 'A-1' }]);
  assert.equal(declined.body.balance_after, 94000);

  const frozen = await post(n.transfer(4, 3, 10));
  assert.deepEqual(frozen.body.reason_codes, ['ACCOUNT_FROZEN']);
  assert.deepEqual(frozen.body.matched_rules, []);

  const incoming = await post(n.event(5, 'SALARY_CREDIT', 4, {
    customer: customer('C-1'), account_id: 'A-1', amount: 1000, source: 'ACME',
  }));
  assert.equal(incoming.body.balance_after, 95000);
});

// --- holds, capacity, verdicts ------------------------------------------------------------------

test('hold capacity per Dhaka hour and analyst verdicts', async () => {
  const n = await night({
    holdCapacity: 1,
    balances: { 'A-1': 10000, 'A-2': 0 },
    rules: [rule('R-H', 1, 'TEST hold all', {
      when: { all: [] }, then: { decision: 'HOLD', reason: 'MULE_ACTIVITY' }, stop: true,
    })],
  });
  const first = await post(n.transfer(2, 10, 1000, {
    rail: 'INTERNAL', counterparty: { account_id: 'A-2', bank: 'BCB', name: 'x', first_seen: null },
  }));
  assert.equal(first.body.decision, 'HOLD');
  assert.equal(first.body.balance_after, 9000);

  const second = await post(n.transfer(3, 20, 1000));
  assert.equal(second.body.decision, 'APPROVE');
  assert.deepEqual(second.body.reason_codes, ['HOLD_CAPACITY_EXCEEDED']);
  assert.deepEqual(second.body.matched_rules, ['R-H']);
  assert.equal(second.body.balance_after, 8000);

  // 23:00 is a new Dhaka hour: capacity is back.
  const third = await post(n.transfer(4, 65, 500));
  assert.equal(third.body.decision, 'HOLD');
  assert.equal(third.body.balance_after, 7500);

  // LEGIT captures and credits the INTERNAL payee; FRAUD releases.
  assert.equal((await post(n.event(5, 'ANALYST_VERDICT', 66, { ref_seq: 2, verdict: 'LEGIT' }))).body.decision, 'ACK');
  await post(n.event(6, 'ANALYST_VERDICT', 67, { ref_seq: 4, verdict: 'FRAUD' }));
  await post(n.event(7, 'ANALYST_VERDICT', 68, { ref_seq: 4, verdict: 'FRAUD' })); // repeated: no effect
  const a1 = await post(n.event(8, 'SALARY_CREDIT', 69, {
    customer: customer('C-1'), account_id: 'A-1', amount: 1, source: 's',
  }));
  assert.equal(a1.body.balance_after, 8001);
  const a2 = await post(n.event(9, 'SALARY_CREDIT', 70, {
    customer: customer('C-2'), account_id: 'A-2', amount: 1, source: 's',
  }));
  assert.equal(a2.body.balance_after, 1001);
});

test('FRAUD verdict marks the payee as confirmed fraud', async () => {
  const n = await night({
    rules: [rule('R-F', 1, 'TEST read confirmed fraud', {
      when: { fact: 'counterparty.confirmed_fraud', op: 'eq', value: true },
      then: { decision: 'DECLINE', reason: 'MULE_ACTIVITY' }, stop: true,
    })],
  });
  const before = await post(n.transfer(2, 1, 100));
  assert.equal(before.body.facts['counterparty.confirmed_fraud'], false);
  await post(n.event(3, 'ANALYST_VERDICT', 2, { ref_seq: 2, verdict: 'FRAUD' }));
  const after = await post(n.transfer(4, 3, 100));
  assert.equal(after.body.decision, 'DECLINE');
  assert.equal(after.body.facts['counterparty.confirmed_fraud'], true);
});

// --- delivery: duplicates, order, gaps ----------------------------------------------------------

test('duplicates replay the first answer; changed payload is a mismatch', async () => {
  const n = await night();
  const t = n.transfer(2, 1, 100);
  const first = await post(t);
  const again = await post({ ...t, received_at: ts(5) });
  assert.deepEqual(again, first);
  const changed = await post({ ...t, amount: 101 });
  assert.deepEqual(changed, { status: 409, body: { error: 'PAYLOAD_MISMATCH' } });
});

test('out-of-order events are processed in seq order', async () => {
  const n = await night({ balances: { 'A-1': 100, 'A-2': 0 } });
  const later = post(n.transfer(3, 2, 100)); // needs the credit from seq 2 first
  await new Promise((r) => setTimeout(r, 50));
  const credit = post(n.event(2, 'SALARY_CREDIT', 1, {
    customer: customer('C-1'), account_id: 'A-1', amount: 50, source: 's',
  }));
  const [l, c] = await Promise.all([later, credit]);
  assert.equal(c.body.balance_after, 150);
  assert.equal(l.body.decision, 'APPROVE');
  assert.equal(l.body.balance_after, 50);
});

test('a lost event is given up after the gap timeout; its late copy is stale', async () => {
  const n = await night({ gapMs: 300 });
  const started = Date.now();
  const third = await post(n.transfer(3, 2, 100));
  assert.equal(third.status, 200);
  assert.ok(Date.now() - started >= 280, 'waited for the gap timeout');
  const late = await post(n.transfer(2, 1, 100));
  assert.deepEqual(late, { status: 409, body: { error: 'STALE_SEQ' } });
});

// --- concurrency --------------------------------------------------------------------------------

test('a rush of withdrawals never overdraws', async () => {
  const n = await night({ balances: { 'A-1': 100, 'A-2': 0 } });
  const results = await Promise.all(
    Array.from({ length: 30 }, (_, i) => post(n.transfer(i + 2, 1 + i / 10, 10))),
  );
  const approved = results.filter((r) => r.body.decision === 'APPROVE').length;
  assert.equal(approved, 10);
  assert.ok(results.every((r) => r.body.balance_after >= 0));
});

// --- facts --------------------------------------------------------------------------------------

test('feature windows are inclusive and keyed', async () => {
  const n = await night({
    rules: [rule('R-W', 1, 'TEST windows', {
      when: { all: [
        { fact: 'f.out_count_10m', op: 'gte', value: 0 },
        { fact: 'f.out_sum_30m_inc', op: 'gte', value: 0 },
        { fact: 'f.card_30m', op: 'gte', value: 0 },
        { fact: 'f.mins_since_login', op: 'gte', value: 0 },
        { fact: 'txn.hour', op: 'gte', value: 0 },
        { fact: 'undefined.risk_score', op: 'gte', value: 0 },
      ] },
      then: { decision: 'APPROVE', reason: 'NONE' }, stop: false,
    })],
  });
  await post(n.event(2, 'LOGIN', 0, { customer: customer('C-1'), device_id: 'D-1', geo: 'Dhaka', success: true }));
  await post(n.transfer(3, 0, 100));
  await post(n.transfer(4, 5, 200));
  const res = await post(n.transfer(5, 10, 300)); // seq 3 is exactly 10 minutes earlier: counts
  assert.deepEqual(res.body.facts, {
    'f.out_count_10m': 2,
    'f.out_sum_30m_inc': 600,
    'f.card_30m': null, // a transfer has no card_id: missing
    'f.mins_since_login': 10,
    'txn.hour': 22,
    'undefined.risk_score': null,
  });
});
