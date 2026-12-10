// Evaluates a compiled ruleset against one event (Rule Language §1.2–§1.4).

const SEVERITY = { APPROVE: 0, HOLD: 1, DECLINE: 2 };

const jsonType = (v) => {
  if (v === null) return 'null';
  if (Array.isArray(v)) return 'array';
  return typeof v;
};
const isScalar = (v) => ['string', 'number', 'boolean'].includes(jsonType(v));
const sameScalar = (a, b) => isScalar(a) && jsonType(a) === jsonType(b) && a === b;
const normalize = (s) => s.normalize('NFC').toLowerCase();

const OPERATORS = {
  eq: (fact, value) => sameScalar(fact, value),
  neq: (fact, value) => isScalar(fact) && jsonType(fact) === jsonType(value) && fact !== value,
  gt: (fact, value) => typeof fact === 'number' && typeof value === 'number' && fact > value,
  gte: (fact, value) => typeof fact === 'number' && typeof value === 'number' && fact >= value,
  lt: (fact, value) => typeof fact === 'number' && typeof value === 'number' && fact < value,
  lte: (fact, value) => typeof fact === 'number' && typeof value === 'number' && fact <= value,
  in: (fact, value) => isScalar(fact) && Array.isArray(value)
    && value.some((element) => sameScalar(fact, element)),
  not_in: (fact, value) => isScalar(fact) && Array.isArray(value)
    && !value.some((element) => sameScalar(fact, element)),
  contains_any: (fact, value) => {
    if (typeof fact !== 'string' || !Array.isArray(value)) return false;
    const haystack = normalize(fact);
    return value.some((element) => typeof element === 'string'
      && haystack.includes(normalize(element)));
  },
};

/** Evaluates a condition tree. Never throws; always returns a boolean. */
const evaluateCondition = (condition, readFact) => {
  if (!condition || typeof condition !== 'object') return false;
  if (Array.isArray(condition.all)) return condition.all.every((c) => evaluateCondition(c, readFact));
  if (Array.isArray(condition.any)) return condition.any.some((c) => evaluateCondition(c, readFact));
  if ('not' in condition) return !evaluateCondition(condition.not, readFact);

  const fact = readFact(condition.fact);
  const missing = fact === undefined || fact === null;
  if (condition.op === 'is_missing') return missing;
  if (missing) return false;
  const operator = OPERATORS[condition.op];
  return operator ? operator(fact, condition.value) : false;
};

/** Every fact keyword a condition tree reads, in first-seen order. */
const collectFacts = (condition, into = []) => {
  if (!condition || typeof condition !== 'object') return into;
  if (Array.isArray(condition.all)) condition.all.forEach((c) => collectFacts(c, into));
  else if (Array.isArray(condition.any)) condition.any.forEach((c) => collectFacts(c, into));
  else if ('not' in condition) collectFacts(condition.not, into);
  else if (typeof condition.fact === 'string' && !into.includes(condition.fact)) {
    into.push(condition.fact);
  }
  return into;
};

/**
 * Runs the ruleset. Rules are already enabled-only and sorted by (priority, id).
 * Several matches combine to the most severe decision (DECLINE > HOLD > APPROVE).
 * reason_codes come only from matched rules whose decision is that winning decision,
 * in evaluation order, without duplicates and without NONE (organisers' clarification).
 */
const runRules = (ruleset, readFact) => {
  const matched = [];
  for (const rule of ruleset.rules) {
    if (evaluateCondition(rule.when, readFact)) {
      matched.push(rule);
      if (rule.stop) break;
    }
  }

  if (matched.length === 0) {
    return {
      decision: ruleset.default.decision,
      reasonCodes: [ruleset.default.reason],
      matched,
    };
  }

  const decision = matched
    .map((r) => r.then.decision)
    .reduce((worst, d) => (SEVERITY[d] > SEVERITY[worst] ? d : worst), 'APPROVE');
  const reasons = [];
  for (const rule of matched) {
    if (rule.then.decision !== decision) continue;
    const reason = rule.then.reason;
    if (reason !== 'NONE' && !reasons.includes(reason)) reasons.push(reason);
  }
  return { decision, reasonCodes: reasons.length ? reasons : ['NONE'], matched };
};

/** The facts to echo: every non-event.* keyword read by the live (enabled) rules. */
const factsReadBy = (ruleset) => {
  const names = [];
  for (const rule of ruleset.rules) collectFacts(rule.when, names);
  return names.filter((name) => !name.startsWith('event.'));
};

module.exports = { runRules, factsReadBy, evaluateCondition, OPERATORS };
