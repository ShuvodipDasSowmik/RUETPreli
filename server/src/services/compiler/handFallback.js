// Fallback compiler: a deterministic, hand-written English parser (./handParser, ES modules).
// Used only when Gemini cannot compile a rule (no key, quota, outage, timeout or unusable answers),
// so a rule is never dropped just because the LLM was unavailable.
const validateCompiled = require('./validateCompiled');

let parserPromise = null;

/** Loads the parser once; safe to call early to warm it. */
const loadParser = () => {
  if (!parserPromise) parserPromise = import('./handParser/parser.js');
  return parserPromise;
};

// The parser names facts outside the keyword table "unknown.*"; this codebase uses "undefined.*".
const renameUnknown = (node) => {
  if (!node || typeof node !== 'object') return node;
  if (Array.isArray(node.all)) return { all: node.all.map(renameUnknown) };
  if (Array.isArray(node.any)) return { any: node.any.map(renameUnknown) };
  if ('not' in node) return { not: renameUnknown(node.not) };
  if (typeof node.fact === 'string' && node.fact.startsWith('unknown.')) {
    return { ...node, fact: `undefined.${node.fact.slice('unknown.'.length)}` };
  }
  return node;
};

/** Compiles one rule text by hand. Throws when the text cannot be read. */
const compileByHand = async (text) => {
  const { compileText } = await loadParser();
  const raw = compileText(String(text));
  return validateCompiled({ when: renameUnknown(raw.when), then: raw.then, stop: raw.stop });
};

module.exports = { compileByHand, loadParser };
