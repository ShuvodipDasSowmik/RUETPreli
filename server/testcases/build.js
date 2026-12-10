// Builds the hard test nights in testcases/*.json (same format as Night_Watch_Night_0.json).
// Every expected response below is worked out BY HAND from the spec, never by running our engine.
// Several matches → most severe decision; reasons only from matched rules with that decision, in
// evaluation order without NONE (organisers' clarification). Other spec gaps are marked "ASSUMPTION".
//   node testcases/build.js      (rewrites the h*.json files)
const fs = require('fs');
const path = require('path');

const BASE_MS = Date.parse('2026-12-10T22:00:00+06:00');
const ts = (minutes) => {
  const d = new Date(BASE_MS + Math.round(minutes * 60) * 1000 + 6 * 3600000);
  return `${d.toISOString().slice(0, 19)}+06:00`;
};

const customer = (n, extra = {}) => ({
  id: `C-${n}`, segment: 'SALARIED', age_band: '26-35', account_age_days: 1200, last_active_days: 1,
  avg_monthly_out: 30000, home_geo: 'Rajshahi', ...extra,
});

const ACK = { decision: 'ACK', reason_codes: ['NONE'], matched_rules: [], actions: [] };
const money = (decision, reasons, matched, balance, facts, actions = []) => {
  const body = { decision, reason_codes: reasons, matched_rules: matched, actions, balance_after: balance };
  if (facts) body.facts = facts;
  return body;
};
const err = (status, code) => ({ status, body: { error: code } });

/** Small DSL: night(id).event(...).expect(...) */
const night = (sessionId, nightName) => {
  const deliveries = [];
  const waves = [];
  let lastEvent = null;
  const api = {
    deliveries,
    waves,
    add(event, expected, extra = {}) {
      const { status = 200, body } = expected.status ? expected : { body: expected };
      deliveries.push({ event, wave: 'seq', status, body, ...extra });
      lastEvent = event;
      return api;
    },
    ev(seq, type, minutes, fields = {}) {
      return { session_id: sessionId, seq, type, ts: ts(minutes), received_at: ts(minutes + 0.05), ...fields };
    },
    last: () => lastEvent,
    /** Sends the given deliveries concurrently in `order` (an out-of-order or rush wave). */
    wave(kind, items, order) {
      const block = waves.length;
      waves.push({ kind, order: order || items.map((d) => d.event.seq) });
      items.forEach((d) => deliveries.push({ ...d, wave: kind, block }));
      return api;
    },
    write(file, note) {
      const out = { night: nightName, note, waves, deliveries };
      fs.writeFileSync(path.join(__dirname, file), `${JSON.stringify(out, null, 2)}\n`);
      console.log(`wrote ${file}: ${deliveries.length} deliveries`);
    },
  };
  return api;
};

const sessionStart = (n, { accounts, rules, holdCapacity = 5, gapMs = 1500 }) => n.ev(1, 'SESSION_START', 0, {
  config: {
    night_start: ts(0), night_end: ts(360), hold_capacity_per_hour: holdCapacity, gap_timeout_ms: gapMs,
    accounts, rules,
  },
});

const transfer = (n, seq, minutes, c, account, amount, payee, extra = {}) => n.ev(seq, 'TRANSFER', minutes, {
  customer: customer(c), account_id: account, amount, rail: 'NPSB', device_id: `D-${c}`, geo: 'Dhaka',
  counterparty: { account_id: payee, bank: 'Eastern Bank', name: 'Payee', first_seen: null },
  ...extra,
});

// ================================================================================================
// H1 · ledger, holds, hold capacity, analyst verdicts, freeze
// ================================================================================================
{
  const n = night('H1', 'H-01');
  const rules = {
    version: 'H1-R1',
    default: { decision: 'APPROVE', reason: 'NONE' },
    rules: [
      { id: 'R-BIG', priority: 10, enabled: true, text: 'If the amount is at least 20000 Taka, hold it for the analysts as an account takeover, and keep checking the rest.' },
      { id: 'R-NEWX', priority: 20, enabled: true, text: "If it's a transfer to a payee this customer has never paid before and the amount is more than 40000, decline it as mule activity, freeze the account, and don't check any further rules." },
    ],
  };
  const accounts = [
    { account_id: 'A-1', customer_id: 'C-1', balance: 50000 },
    { account_id: 'A-2', customer_id: 'C-2', balance: 1000 },
    { account_id: 'A-3', customer_id: 'C-3', balance: 0 },
  ];
  const old = (payee) => ({ account_id: payee, bank: 'Eastern Bank', name: 'Old payee', first_seen: '2026-01-01' });

  n.add(sessionStart(n, { accounts, rules, holdCapacity: 2 }), ACK);
  // A-1: 50000 → approve 5000 → 45000
  n.add(transfer(n, 2, 1, 1, 'A-1', 5000, 'X-1', { counterparty: old('X-1') }),
    money('APPROVE', ['NONE'], [], 45000, { 'counterparty.is_new': false }));
  // HOLD (cap 1/2 in 22:00 hour), INTERNAL to A-3: reserved, A-3 not credited yet. 45000 → 20000
  n.add(transfer(n, 3, 2, 1, 'A-1', 25000, 'A-3', { rail: 'INTERNAL', counterparty: { ...old('A-3'), first_seen: '2026-05-01' } }),
    money('HOLD', ['ACCOUNT_TAKEOVER'], ['R-BIG'], 20000, { 'counterparty.is_new': false }));
  // 21000 > 20000 available → step 3
  n.add(n.ev(4, 'CARD_TXN', 3, {
    customer: customer(1), account_id: 'A-1', amount: 21000, card_id: 'K-1',
    merchant: { id: 'M-1', category: 'ELECTRONICS', country: 'BD' }, entry_mode: 'POS',
  }), money('DECLINE', ['INSUFFICIENT_FUNDS'], [], 20000));
  n.add(n.ev(5, 'SALARY_CREDIT', 4, { customer: customer(1), account_id: 'A-1', amount: 30000, source: 'ACME Ltd' }),
    money('APPROVE', ['NONE'], [], 50000));
  // HOLD 2/2. 50000 → 30000. is_new is missing on a cash-out → null
  n.add(n.ev(6, 'MFS_CASHOUT', 5, { customer: customer(1), account_id: 'A-1', amount: 20000, agent_id: 'AG-1', geo: 'Dhaka' }),
    money('HOLD', ['ACCOUNT_TAKEOVER'], ['R-BIG'], 30000, { 'counterparty.is_new': null }));
  // capacity used up → APPROVE, matched_rules kept. 30000 → 10000
  n.add(n.ev(7, 'BILL_PAY', 6, { customer: customer(1), account_id: 'A-1', amount: 20000, biller_category: 'ELECTRICITY' }),
    money('APPROVE', ['HOLD_CAPACITY_EXCEEDED'], ['R-BIG'], 10000, { 'counterparty.is_new': null }));
  n.add(n.ev(8, 'ANALYST_VERDICT', 7, { ref_seq: 3, verdict: 'LEGIT' }), ACK); // capture: A-3 += 25000
  n.add(n.ev(9, 'ANALYST_VERDICT', 8, { ref_seq: 6, verdict: 'FRAUD' }), ACK); // release: A-1 += 20000 → 30000
  n.add(n.ev(10, 'ANALYST_VERDICT', 9, { ref_seq: 6, verdict: 'LEGIT' }), ACK); // already resolved: nothing
  n.add(n.ev(11, 'ANALYST_VERDICT', 10, { ref_seq: 7, verdict: 'FRAUD' }), ACK); // not a HOLD: nothing
  n.add(n.ev(12, 'REMITTANCE_IN', 11, { customer: customer(3), account_id: 'A-3', amount: 30000, source_country: 'MY' }),
    money('APPROVE', ['NONE'], [], 55000)); // 25000 + 30000
  // Both rules match. Most severe wins (DECLINE); reasons only from the DECLINE rule
  // (organisers' clarification). Freeze A-3.
  n.add(transfer(n, 13, 12, 3, 'A-3', 45000, 'X-9'),
    money('DECLINE', ['MULE_ACTIVITY'], ['R-BIG', 'R-NEWX'], 55000,
      { 'counterparty.is_new': true }, [{ type: 'FREEZE', account_id: 'A-3' }]));
  n.add(transfer(n, 14, 13, 3, 'A-3', 100, 'X-1', { counterparty: old('X-1') }),
    money('DECLINE', ['ACCOUNT_FROZEN'], [], 55000));
  n.add(n.ev(15, 'SALARY_CREDIT', 14, { customer: customer(3), account_id: 'A-3', amount: 1000, source: 'ACME Ltd' }),
    money('APPROVE', ['NONE'], [], 56000)); // money in reaches a frozen account
  // 23:10 is a new Dhaka hour: capacity is back. A-1 30000 → 10000
  n.add(transfer(n, 16, 70, 1, 'A-1', 20000, 'X-1', { counterparty: old('X-1') }),
    money('HOLD', ['ACCOUNT_TAKEOVER'], ['R-BIG'], 10000, { 'counterparty.is_new': false }));
  n.add(n.ev(17, 'SESSION_END', 71), ACK);
  n.write('h1_ledger_holds_verdicts.json', 'Holds, hourly hold capacity, LEGIT/FRAUD verdicts, INTERNAL credit, freeze, frozen account.');
}

// ================================================================================================
// H2 · delivery: out-of-order wave, duplicates, payload mismatch, invalid event, lost + stale copy
// ================================================================================================
{
  const n = night('H2', 'H-02');
  const rules = {
    version: 'H2-R1',
    default: { decision: 'APPROVE', reason: 'NONE' },
    rules: [
      { id: 'R-CT', priority: 10, enabled: true, text: 'If the account has already made 2 or more outgoing payments (transfers, MFS cash-outs, card payments or bill payments) in the 10 minutes before this one, decline it as card testing and keep checking the rest.' },
    ],
  };
  const card = (seq, minutes, amount) => n.ev(seq, 'CARD_TXN', minutes, {
    customer: customer(1), account_id: 'A-1', amount, card_id: 'K-1',
    merchant: { id: 'M-7', category: 'GAMING', country: 'SG' }, entry_mode: 'ONLINE',
  });

  n.add(sessionStart(n, { accounts: [{ account_id: 'A-1', customer_id: 'C-1', balance: 10000 }], rules }), ACK);
  const c2 = card(2, 1, 100);
  const c3 = card(3, 2, 100);
  const c4 = card(4, 3, 100);
  const bodyC3 = money('APPROVE', ['NONE'], [], 9800, { 'f.out_count_10m': 1 });
  // Sent 4, 3, 2 at once: must still be processed 2 → 3 → 4.
  n.wave('ooo', [
    { event: c2, status: 200, body: money('APPROVE', ['NONE'], [], 9900, { 'f.out_count_10m': 0 }) },
    { event: c3, status: 200, body: bodyC3 },
    { event: c4, status: 200, body: money('DECLINE', ['CARD_TESTING'], ['R-CT'], 9800, { 'f.out_count_10m': 2 }) },
  ], [4, 3, 2]);
  // Duplicate of seq 3 (later received_at): exactly the first answer.
  n.add({ ...c3, received_at: ts(9) }, bodyC3);
  // A declined payment still counts in history: seq 2, 3, 4 → 3.
  const c5 = card(5, 4, 100);
  n.add(c5, money('DECLINE', ['CARD_TESTING'], ['R-CT'], 9800, { 'f.out_count_10m': 3 }));
  n.add({ ...c5, amount: 999 }, err(409, 'PAYLOAD_MISMATCH'));
  // Invalid event: 400, changes nothing, does not take seq 6's turn.
  n.add(transfer(n, 6, 20, 1, 'A-1', -5, 'X-1'), err(400, 'INVALID_FIELD'));
  // Window [10, 20]: no outgoing payment in it → 0.
  n.add(transfer(n, 6, 20, 1, 'A-1', 500, 'X-1'), money('APPROVE', ['NONE'], [], 9300, { 'f.out_count_10m': 0 }));
  // seq 7 is lost: seq 8 is answered after gap_timeout_ms (1500 ms).
  n.add(n.ev(8, 'SALARY_CREDIT', 22, { customer: customer(1), account_id: 'A-1', amount: 100, source: 'ACME Ltd' }),
    money('APPROVE', ['NONE'], [], 9400));
  // The late copy of seq 7 arrives 4 s after its slot was given up.
  n.add(transfer(n, 7, 21, 1, 'A-1', 100, 'X-1'), err(409, 'STALE_SEQ'), { delay_ms: 4000 });
  // seq 7 never entered history: only seq 6 is in [13, 23].
  n.add(transfer(n, 9, 23, 1, 'A-1', 100, 'X-1'), money('APPROVE', ['NONE'], [], 9300, { 'f.out_count_10m': 1 }));
  n.add({ ...transfer(n, 10, 24, 1, 'A-1', 100, 'X-1'), session_id: 'H2-NEVER-STARTED' }, err(400, 'UNKNOWN_SESSION'));
  n.add('{"session_id": "H2", "seq": 10,', err(400, 'MALFORMED_JSON'));
  n.add(n.ev(10, 'SESSION_END', 30), ACK);
  n.write('h2_delivery.json', 'Out-of-order wave, duplicate, payload mismatch, invalid event, lost event + stale late copy, unknown session, malformed JSON.');
}

// ================================================================================================
// H3 · features over history + mid-night ruleset replacement, Bangla memo, not/in, is_missing
// ================================================================================================
{
  const n = night('H3', 'H-03');
  const rulesR1 = {
    version: 'H3-R1',
    default: { decision: 'APPROVE', reason: 'NONE' },
    rules: [
      { id: 'R-OFF', priority: 1, enabled: false, text: "Decline it as an account takeover if the amount is at least 1, and don't check any further rules." },
      { id: 'R-MEMO', priority: 5, enabled: true, text: 'If the memo contains any of these, ignoring case: "LOTTERY", "লটারি", hold it for the analysts as a social engineering scam, and keep checking the rest.' },
    ],
  };
  const rulesR2 = {
    version: 'H3-R2',
    default: { decision: 'APPROVE', reason: 'NONE' },
    rules: [
      { id: 'R-ATO', priority: 10, enabled: true, text: "Decline it as an account takeover and freeze the account when all of these hold: the customer's SIM was swapped 30 minutes ago or less, the customer has failed to log in 2 or more times in the 30 minutes before this event, and the payee was added as a beneficiary 20 minutes ago or less. Don't check any further rules." },
      { id: 'R-MULE', priority: 20, enabled: true, text: "Hold it for the analysts as mule activity when either 2 or more different accounts sent transfers to this payee's account in the 60 minutes before this one, this one included, or the memo of this account's latest earlier transfer is missing or null. Keep checking the rest." },
      { id: 'R-A0', priority: 20, enabled: true, text: 'Approve it with no fraud reason when it is not the case that the hour on a Dhaka clock is one of these: 22, 23, and keep checking the rest.' },
    ],
  };
  const accounts = [
    { account_id: 'A-1', customer_id: 'C-1', balance: 100000 },
    { account_id: 'A-2', customer_id: 'C-2', balance: 50000 },
  ];
  const login = (seq, minutes, device, success) => n.ev(seq, 'LOGIN', minutes, {
    customer: customer(1), device_id: device, geo: 'Dhaka', success,
  });

  n.add(sessionStart(n, { accounts, rules: rulesR1 }), ACK);
  n.add(login(2, 0, 'D-1', false), ACK);
  n.add(login(3, 5, 'D-2', false), ACK);
  n.add(login(4, 10, 'D-2', true), ACK);
  n.add(n.ev(5, 'SIM_SWAP', 12, { customer: customer(1) }), ACK);
  n.add(n.ev(6, 'BENEFICIARY_ADD', 15, {
    customer: customer(1), beneficiary: { account_id: 'X-77', bank: 'City Bank', name: 'Rakib Traders' },
  }), ACK);
  // contains_any is case-insensitive and matches Bangla. Only event.* is read → facts {}.
  n.add(transfer(n, 7, 20, 1, 'A-1', 3000, 'X-77', { memo: 'Lottery prize - লটারি জিতেছেন' }),
    money('HOLD', ['SOCIAL_ENGINEERING_SCAM'], ['R-MEMO'], 97000, {}));
  n.add(n.ev(8, 'RULES_UPDATE', 25, { rules: rulesR2 }), ACK);
  // R-ATO: sim swap 18 min ago; failed logins in [0, 30] = 2 (m0 is on the window edge);
  // beneficiary added 15 min ago → DECLINE + freeze, stop. Facts of every enabled rule are echoed.
  n.add(transfer(n, 9, 30, 1, 'A-1', 5000, 'X-77'),
    money('DECLINE', ['ACCOUNT_TAKEOVER'], ['R-ATO'], 97000, {
      'f.mins_since_sim_swap': 18,
      'f.failed_logins_30m': 2,
      'counterparty.mins_since_beneficiary_add': 15,
      'txn.hour': 22,
      'f.senders_to_cp_60m': 1,
      'f.last_memo': 'Lottery prize - লটারি জিতেছেন',
    }, [{ type: 'FREEZE', account_id: 'A-1' }]));
  // A-2 → X-77: senders in [−29, 31] = A-1 (seq 7, seq 9 declined but counted) + A-2 → 2. R-A0 is
  // checked before R-MULE (same priority, "R-A0" < "R-MULE") but hour 22 is in the list.
  n.add(transfer(n, 10, 31, 2, 'A-2', 1000, 'X-77', { counterparty: { account_id: 'X-77', bank: 'City Bank', name: 'Rakib', first_seen: '2026-12-01' } }),
    money('HOLD', ['MULE_ACTIVITY'], ['R-MULE'], 49000, {
      'f.mins_since_sim_swap': null,
      'f.failed_logins_30m': 0,
      'counterparty.mins_since_beneficiary_add': null,
      'txn.hour': 22,
      'f.senders_to_cp_60m': 2,
      'f.last_memo': null,
    }));
  n.add(n.ev(11, 'ANALYST_VERDICT', 95, { ref_seq: 9, verdict: 'FRAUD' }), ACK);
  // 00:05 → hour 0. R-A0 matches (APPROVE, continue); R-MULE: senders in [65,125] = only A-2 → 1,
  // but A-2's latest earlier transfer (seq 10) has no memo → is_missing → HOLD.
  // ASSUMPTION: most severe wins (HOLD); NONE is dropped from reasons.
  n.add(transfer(n, 12, 125, 2, 'A-2', 2000, 'X-77', { counterparty: { account_id: 'X-77', bank: 'City Bank', name: 'Rakib', first_seen: '2026-12-01' } }),
    money('HOLD', ['MULE_ACTIVITY'], ['R-A0', 'R-MULE'], 47000, {
      'f.mins_since_sim_swap': null,
      'f.failed_logins_30m': 0,
      'counterparty.mins_since_beneficiary_add': null,
      'txn.hour': 0,
      'f.senders_to_cp_60m': 1,
      'f.last_memo': null,
    }));
  n.add(n.ev(13, 'SESSION_END', 126), ACK);
  n.write('h3_features_rules_update.json', 'History features across a mid-night RULES_UPDATE, disabled rule, Bangla contains_any, not/in, is_missing, priority tie by id, window edges.');
}

// ================================================================================================
// H4 · rush: 25 concurrent cash-outs against 1000 Taka, sent in reverse order
// ================================================================================================
{
  const n = night('H4', 'H-04');
  const rules = { version: 'H4-R1', default: { decision: 'APPROVE', reason: 'NONE' }, rules: [] };
  n.add(sessionStart(n, { accounts: [{ account_id: 'A-1', customer_id: 'C-1', balance: 1000 }], rules }), ACK);
  const items = [];
  for (let seq = 2; seq <= 26; seq += 1) {
    const approved = seq <= 11; // ten cash-outs of 100 fit, in seq order
    items.push({
      event: n.ev(seq, 'MFS_CASHOUT', seq * 0.25, {
        customer: customer(1), account_id: 'A-1', amount: 100, agent_id: `AG-${seq % 3}`, geo: 'Dhaka',
      }),
      status: 200,
      body: approved
        ? money('APPROVE', ['NONE'], [], 1000 - (seq - 1) * 100, {})
        : money('DECLINE', ['INSUFFICIENT_FUNDS'], [], 0),
    });
  }
  n.wave('rush', items, items.map((d) => d.event.seq).reverse());
  n.add(n.ev(27, 'SESSION_END', 10), ACK);
  n.write('h4_rush.json', '25 cash-outs of 100 sent at once (reverse order) against 1000: exactly seq 2..11 approved, never below 0.');
}

// ================================================================================================
// H5 · validation: one problem per event, each answered with its exact code
// ================================================================================================
{
  const n = night('H5', 'H-05');
  const rules = { version: 'H5-R1', default: { decision: 'APPROVE', reason: 'NONE' }, rules: [] };
  const start = sessionStart(n, {
    accounts: [{ account_id: 'A-1', customer_id: 'C-1', balance: 5000 }, { account_id: 'A-2', customer_id: 'C-2', balance: 0 }],
    rules,
  });
  n.add(start, ACK);
  n.add({ ...start, received_at: ts(1) }, ACK); // duplicate SESSION_START → same ACK

  const good = transfer(n, 2, 1, 1, 'A-1', 100, 'X-1');
  const without = (obj, key) => { const copy = JSON.parse(JSON.stringify(obj)); delete copy[key]; return copy; };
  const bad = [
    [without(good, 'amount'), 'MISSING_FIELD'],
    [{ ...good, amount: null }, 'MISSING_FIELD'],
    [{ ...good, amount: 12.5 }, 'INVALID_FIELD'],
    [{ ...good, amount: '100' }, 'INVALID_FIELD'],
    [{ ...good, amount: 0 }, 'INVALID_FIELD'],
    [{ ...good, rail: 'SWIFT' }, 'INVALID_FIELD'],
    [{ ...good, ts: '2026-12-10T22:01:00+05:00' }, 'INVALID_FIELD'],
    [{ ...good, ts: '2026-12-10T22:01:00.000+06:00' }, 'INVALID_FIELD'],
    [{ ...good, memo: 42 }, 'INVALID_FIELD'],
    [{ ...good, customer: { ...good.customer, segment: 'VIP' } }, 'INVALID_FIELD'],
    [without(good, 'customer'), 'MISSING_FIELD'],
    [{ ...good, counterparty: { account_id: 'X-1', bank: 'B', name: 'N' } }, 'MISSING_FIELD'],
    [{ ...good, counterparty: { ...good.counterparty, first_seen: '2026-02-30' } }, 'INVALID_FIELD'],
    [{ ...good, type: 'WIRE_TRANSFER' }, 'UNKNOWN_TYPE'],
    [{ ...good, account_id: 'A-404' }, 'UNKNOWN_ACCOUNT'],
    [{ ...good, rail: 'INTERNAL', counterparty: { ...good.counterparty, account_id: 'A-404' } }, 'UNKNOWN_ACCOUNT'],
    [n.ev(2, 'LOGIN', 1, { customer: customer(1), device_id: 'D-1', geo: 'Dhaka', success: 'true' }), 'INVALID_FIELD'],
    [n.ev(2, 'CARD_TXN', 1, { customer: customer(1), account_id: 'A-1', amount: 5, card_id: 'K', merchant: { id: 'M', category: 'G', country: 'BD' }, entry_mode: 'CHIP' }), 'INVALID_FIELD'],
    [n.ev(2, 'ANALYST_VERDICT', 1, { ref_seq: 1, verdict: 'MAYBE' }), 'INVALID_FIELD'],
    [without(n.ev(2, 'SESSION_END', 1), 'seq'), 'MISSING_FIELD'],
  ];
  bad.forEach(([event, code]) => n.add(event, err(400, code)));
  n.add('[1, 2, 3]', err(400, 'MALFORMED_JSON'));
  n.add('', err(400, 'MALFORMED_JSON'));
  // None of the above took seq 2's turn; empty memo string is a present value and is valid.
  n.add({ ...good, memo: '' }, money('APPROVE', ['NONE'], [], 4900, {}));
  n.add(n.ev(3, 'SESSION_END', 2), ACK);
  n.write('h5_validation.json', 'Every 400 code, one problem per event; none of them takes the seq turn.');
}
