// Checks and normalises an LLM-produced rule. Throws with a short message when it is not usable.
const { DECISIONS, FRAUD_REASONS } = require('../../constants/domain');

const OPS = ['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'in', 'not_in', 'contains_any', 'is_missing'];
const NUMERIC_OPS = ['gt', 'gte', 'lt', 'lte'];
const LIST_OPS = ['in', 'not_in', 'contains_any'];
const MAX_DEPTH = 8;

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isScalar = (v) => v === null || ['string', 'number', 'boolean'].includes(typeof v);

const normalizeCondition = (node, depth = 0) => {
  if (depth > MAX_DEPTH) throw new Error('condition nested too deeply');
  if (!isObject(node)) throw new Error('condition must be an object');

  if ('all' in node || 'any' in node) {
    const key = 'all' in node ? 'all' : 'any';
    if (!Array.isArray(node[key])) throw new Error(`"${key}" must be an array`);
    // all(a, all(b, c)) == all(a, b, c), and the same for any: flatten for a canonical form.
    const children = node[key]
      .map((child) => normalizeCondition(child, depth + 1))
      .flatMap((child) => (Object.keys(child).length === 1 && Array.isArray(child[key]) ? child[key] : [child]));
    return { [key]: children };
  }
  if ('not' in node) return { not: normalizeCondition(node.not, depth + 1) };

  const { fact, op, value } = node;
  if (typeof fact !== 'string' || !fact) throw new Error('leaf needs a "fact" string');
  if (!OPS.includes(op)) throw new Error(`unknown op "${op}"`);
  if (op === 'is_missing') return { fact, op, value: null };
  if (NUMERIC_OPS.includes(op) && typeof value !== 'number') throw new Error(`${op} needs a number`);
  if (LIST_OPS.includes(op)) {
    if (!Array.isArray(value) || !value.every(isScalar)) throw new Error(`${op} needs an array`);
    if (op === 'contains_any' && !value.every((v) => typeof v === 'string')) {
      throw new Error('contains_any needs strings');
    }
  } else if (!isScalar(value)) {
    throw new Error(`${op} needs a scalar value`);
  }
  return { fact, op, value };
};

const validateCompiled = (raw) => {
  if (!isObject(raw)) throw new Error('rule must be an object');
  const then = raw.then || {};
  if (!DECISIONS.includes(then.decision)) throw new Error('then.decision is invalid');
  if (!FRAUD_REASONS.includes(then.reason)) throw new Error('then.reason is invalid');
  if (typeof raw.stop !== 'boolean') throw new Error('stop must be a boolean');

  return {
    when: normalizeCondition(raw.when),
    then: {
      decision: then.decision,
      reason: then.reason,
      freeze: then.decision === 'DECLINE' && then.freeze === true,
    },
    stop: raw.stop,
  };
};

module.exports = validateCompiled;
