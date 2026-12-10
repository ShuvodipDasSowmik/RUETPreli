// Turns a ruleset with spoken rules into a compiled ruleset (Rule Language §1, §1.8).
// Each rule text gets its own LLM call (Gemini), all in parallel: batching several texts into one
// call let rules bleed into each other. When a model is rate-limited or overloaded the next model
// in config.geminiModels is tried. Results are cached by exact text (memory + Neon), so the same
// text always compiles the same way.
// If Gemini cannot compile a rule at all, the hand-written parser (compiler/handParser) compiles
// it instead, so a rule is not dropped while the LLM is unavailable.
const crypto = require('crypto');
const config = require('../config');
const { SYSTEM_PROMPT, PROMPT_VERSION } = require('./compiler/prompt');
const { generateJson } = require('./compiler/gemini');
const validateCompiled = require('./compiler/validateCompiled');
const ruleCacheModel = require('../models/ruleCacheModel');
const { compileByHand, loadParser } = require('./compiler/handFallback');

const MIN_ATTEMPT_MS = 1200;
const RESERVE_FOR_RETRY_MS = 2000;

const memoryCache = new Map(); // cacheKey -> compiled rule body
const inFlight = new Map(); // cacheKey -> Promise<compiled body | null> (shared by racing nights)

loadParser().catch((err) => console.error('hand parser failed to load:', err.message));

const cacheKeyFor = (text) => crypto
  .createHash('sha256')
  .update(`${PROMPT_VERSION}|${text}`)
  .digest('hex');

const extractJson = (text) => {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start === -1 || end < start) throw new Error('no JSON object in answer');
  return JSON.parse(text.slice(start, end + 1));
};

/** Asks the models in turn until one returns a valid compiled rule. */
const askModels = async (text, deadline) => {
  const models = config.geminiModels;
  let lastError = new Error('compile budget exhausted');
  let user = `Text: ${JSON.stringify(text)}\nOutput:`;

  for (let attempt = 0; attempt < models.length * 2; attempt += 1) {
    const model = models[attempt % models.length];
    const timeLeft = deadline - Date.now();
    if (timeLeft < MIN_ATTEMPT_MS) break;
    const timeoutMs = Math.min(timeLeft, Math.max(MIN_ATTEMPT_MS, timeLeft - RESERVE_FOR_RETRY_MS));
    try {
      const answer = await generateJson({ model, system: SYSTEM_PROMPT, user, timeoutMs });
      return { compiled: validateCompiled(extractJson(answer)), model };
    } catch (err) {
      lastError = err;
      console.error(`compile via ${model} failed: ${String(err.message).split('\n')[0]}`);
      if (!/^Gemini /.test(err.message) && err.name !== 'AbortError') {
        // The model answered but the rule was unusable: say why, and let the next model try.
        user = `Text: ${JSON.stringify(text)}\nA previous answer was unusable (${err.message}). Answer with only the JSON object.\nOutput:`;
      }
    }
  }
  throw lastError;
};

/** Compiles one text, once: cached, or shared with a compile already running. Null on failure. */
const compileOne = (text, deadline) => {
  const key = cacheKeyFor(text);
  if (memoryCache.has(key)) return Promise.resolve(memoryCache.get(key));
  if (inFlight.has(key)) return inFlight.get(key);

  const promise = askModels(text, deadline)
    .then(({ compiled, model }) => {
      memoryCache.set(key, compiled);
      ruleCacheModel.save(key, text, compiled, model)
        .catch((err) => console.error('rule cache save failed:', err.message));
      return compiled;
    })
    .catch(async (err) => {
      console.error(`Gemini could not compile rule text: ${String(err.message).split('\n')[0]}`);
      // Fallback: the hand-written parser. Not cached, so a later ruleset retries Gemini first.
      try {
        const compiled = await compileByHand(text);
        console.error('Compiled by the hand-written parser instead.');
        return compiled;
      } catch (handErr) {
        console.error(`Hand parser could not compile it either: ${handErr.message}`);
        return null;
      }
    })
    .finally(() => inFlight.delete(key));
  inFlight.set(key, promise);
  return promise;
};

/** Compiles many texts in parallel. Resolves to compiled bodies (or null) aligned with `texts`. */
const compileTexts = (texts, deadline) => Promise.all(texts.map((text) => compileOne(text, deadline)));

const byPriorityThenId = (a, b) => {
  if (a.priority !== b.priority) return a.priority - b.priority;
  if (a.id === b.id) return 0;
  return a.id < b.id ? -1 : 1; // code-point order
};

/**
 * Compiles every enabled rule. A rule that cannot be compiled is left out
 * (we never answer 422: the expected answer to a ruleset is always ACK).
 */
const compileRuleset = async (ruleset) => {
  const deadline = Date.now() + config.compileBudgetMs;
  const enabled = ruleset.rules.filter((rule) => rule && rule.enabled === true);
  const bodies = await compileTexts(enabled.map((rule) => String(rule.text)), deadline);

  return {
    version: ruleset.version,
    default: ruleset.default,
    rules: enabled
      .map((rule, i) => (bodies[i] ? { id: rule.id, priority: rule.priority, ...bodies[i] } : null))
      .filter(Boolean)
      .sort(byPriorityThenId),
  };
};

/** Loads persisted compiled rules into memory at startup. */
const warmCache = async () => {
  const rows = await ruleCacheModel.loadAll();
  rows.forEach((row) => memoryCache.set(row.cache_key, row.compiled));
  return rows.length;
};

/** Stores a known compilation for a text (used by tests to run without the LLM). */
const primeCache = (text, compiled) => memoryCache.set(cacheKeyFor(text), validateCompiled(compiled));

module.exports = {
  compileRuleset, compileTexts, warmCache, primeCache,
};
