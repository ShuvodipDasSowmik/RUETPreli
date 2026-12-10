// Bank mechanics (Problem Statement §10): processes one valid, in-order event of a night.
const { isMoneyIn, isMoneyOut } = require('../constants/domain');
const { parseTimestamp, dhakaHourBucket } = require('../utils/time');
const { createFactReader } = require('./facts');
const { runRules, factsReadBy } = require('./ruleEngine');
const { compileRuleset } = require('./ruleCompiler');

const ok = (body) => ({ status: 200, body });

const ACK = () => ok({
  decision: 'ACK', reason_codes: ['NONE'], matched_rules: [], actions: [],
});

const formatValue = (v) => (v === undefined || v === null ? 'null' : JSON.stringify(v).replace(/^"|"$/g, ''));

const describeFacts = (facts) => {
  const entries = Object.entries(facts);
  if (entries.length === 0) return '';
  return `; facts: ${entries.map(([k, v]) => `${k}=${formatValue(v)}`).join(', ')}`;
};

// --- Event handlers -----------------------------------------------------------------------------

const handleRulesetEvent = async (session, rulesetJson) => {
  session.ruleset = await compileRuleset(rulesetJson);
  return ACK();
};

const handleMoneyIn = (session, event) => {
  const account = session.getAccount(event.account_id);
  account.available += event.amount;
  return ok({
    decision: 'APPROVE',
    reason_codes: ['NONE'],
    matched_rules: [],
    actions: [],
    balance_after: account.available,
    facts: {},
    explanation: `APPROVE: incoming ${event.type} of ${event.amount} credited; money coming in is never checked by rules.`,
  });
};

const systemDecline = (account, reason, why) => ok({
  decision: 'DECLINE',
  reason_codes: [reason],
  matched_rules: [],
  actions: [],
  balance_after: account.available,
  facts: {},
  explanation: `DECLINE (${reason}): ${why}`,
});

const handleMoneyOut = (session, event, tsMs) => {
  const account = session.getAccount(event.account_id);

  // Step 2: frozen account. Step 3: funds.
  if (account.frozen) {
    return systemDecline(account, 'ACCOUNT_FROZEN', `account ${account.accountId} is frozen.`);
  }
  if (account.available < event.amount) {
    return systemDecline(
      account,
      'INSUFFICIENT_FUNDS',
      `available balance ${account.available} is lower than the amount ${event.amount}.`,
    );
  }

  // Step 4: rule engine.
  const readFact = createFactReader({ session, event, tsMs });
  const { ruleset } = session;
  const outcome = runRules(ruleset, readFact);
  const facts = {};
  for (const name of factsReadBy(ruleset)) {
    const value = readFact(name);
    facts[name] = value === undefined ? null : value;
  }

  let { decision, reasonCodes } = outcome;
  const matchedRules = outcome.matched.map((r) => r.id);
  const ruleSource = matchedRules.length ? matchedRules.join(', ') : 'default';
  let explanation = `${decision} by ${ruleSource} (${reasonCodes.join(', ')})`;

  // Step 5: analyst capacity for HOLDs, per Dhaka clock hour of the event.
  if (decision === 'HOLD') {
    const hour = dhakaHourBucket(tsMs);
    const used = session.holdsUsedPerHour.get(hour) || 0;
    if (used >= session.holdCapacityPerHour) {
      decision = 'APPROVE';
      reasonCodes = ['HOLD_CAPACITY_EXCEEDED'];
      explanation += `; hold capacity of ${session.holdCapacityPerHour} for this hour is used up, so APPROVE`;
    } else {
      session.holdsUsedPerHour.set(hour, used + 1);
    }
  }

  // Step 6: freeze.
  const actions = [];
  const freeze = decision === 'DECLINE'
    && outcome.matched.some((r) => r.then.decision === 'DECLINE' && r.then.freeze);
  if (freeze) {
    account.frozen = true;
    actions.push({ type: 'FREEZE', account_id: account.accountId });
    explanation += `; account ${account.accountId} frozen`;
  }

  // Step 7: money effect.
  const creditTo = event.type === 'TRANSFER' && event.rail === 'INTERNAL'
    ? event.counterparty.account_id
    : null;
  if (decision === 'APPROVE') {
    account.available -= event.amount;
    if (creditTo) session.getAccount(creditTo).available += event.amount;
  } else if (decision === 'HOLD') {
    account.available -= event.amount;
    session.holds.set(event.seq, {
      accountId: account.accountId, amount: event.amount, creditTo, open: true,
    });
  }

  return ok({
    decision,
    reason_codes: reasonCodes,
    matched_rules: matchedRules,
    actions,
    balance_after: account.available,
    facts,
    explanation: `${explanation}${describeFacts(facts)}.`,
  });
};

// §10.4: settle an open hold, and learn confirmed-fraud payees.
const handleVerdict = (session, event) => {
  const hold = session.holds.get(event.ref_seq);
  if (hold && hold.open && event.ref_seq < event.seq) {
    hold.open = false;
    if (event.verdict === 'FRAUD') {
      session.getAccount(hold.accountId).available += hold.amount; // released
    } else if (hold.creditTo) {
      session.getAccount(hold.creditTo).available += hold.amount; // captured, credit payee
    }
  }

  const referenced = session.eventsBySeq.get(event.ref_seq);
  if (event.verdict === 'FRAUD' && referenced && referenced.type === 'TRANSFER') {
    session.confirmedFraudPayees.add(referenced.counterparty.account_id);
  }
  return ACK();
};

// --- Entry point --------------------------------------------------------------------------------

/** Processes one event in its seq turn and records it in the night's history. */
const processEvent = async (session, event) => {
  const tsMs = parseTimestamp(event.ts);
  let result;

  if (event.type === 'SESSION_START') result = await handleRulesetEvent(session, event.config.rules);
  else if (event.type === 'RULES_UPDATE') result = await handleRulesetEvent(session, event.rules);
  else if (isMoneyIn(event.type)) result = handleMoneyIn(session, event);
  else if (isMoneyOut(event.type)) result = handleMoneyOut(session, event, tsMs);
  else if (event.type === 'ANALYST_VERDICT') result = handleVerdict(session, event);
  else result = ACK();

  session.history.push({ event, tsMs });
  session.eventsBySeq.set(event.seq, event);
  return result;
};

module.exports = { processEvent };
