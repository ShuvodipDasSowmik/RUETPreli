// Turns a ruleset with spoken rules into a compiled ruleset (Rule Language §1, §1.8).
// Each distinct text is compiled once by the LLM (Gemini, with a fallback model) and cached (memory + Neon), so the same
// text always compiles the same way.
const crypto = require('crypto');
const config = require('../config');
const { SYSTEM_PROMPT, PROMPT_VERSION } = require('./compiler/prompt');
const { generateJson } = require('./compiler/gemini');
const validateCompiled = require('./compiler/validateCompiled');
const ruleCacheModel = require('../models/ruleCacheModel');

const MAX_ATTEMPTS = 3;
const MIN_ATTEMPT_MS = 1500;

const memoryCache = new Map(); // cacheKey -> compiled rule body
const inFlight = new Map(); // cacheKey -> Promise (one LLM call per text, even when nights race)

const cacheKeyFor = (text) => crypto
  .createHash('sha256')
  .update(`${PROMPT_VERSION}|${text}`)
  .digest('hex');

// Attempt 1 uses the main model; retries alternate with the fallback (overload, bad output).
const modelForAttempt = (attempt) => (attempt % 2 === 1
  ? config.geminiModel
  : config.geminiFallbackModel);

const extractJson = (text) => {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start === -1 || end < start) throw new Error('no JSON object in answer');
  return JSON.parse(text.slice(start, end + 1));
};

const askModel = async (text, deadline) => {
  let lastError;
  let user = `Text: ${JSON.stringify(text)}\nOutput:`;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    const timeLeft = deadline - Date.now();
    if (timeLeft < MIN_ATTEMPT_MS) break;
    try {
      const model = modelForAttempt(attempt);
      // Leave room for a retry unless this is the last chance.
      const timeoutMs = attempt < MAX_ATTEMPTS ? Math.min(timeLeft, Math.max(MIN_ATTEMPT_MS, timeLeft - 2500)) : timeLeft;
      const answer = await generateJson({ model, system: SYSTEM_PROMPT, user, timeoutMs });
      return { compiled: validateCompiled(extractJson(answer)), model };
    } catch (err) {
      lastError = err;
      user = `Text: ${JSON.stringify(text)}\nYour previous answer was unusable (${err.message}). Answer again with only the JSON object.\nOutput:`;
    }
  }
  throw lastError || new Error('compile budget exhausted');
};

const compileText = (text, deadline) => {
  const key = cacheKeyFor(text);
  if (memoryCache.has(key)) return Promise.resolve(memoryCache.get(key));
  if (inFlight.has(key)) return inFlight.get(key);

  const promise = askModel(text, deadline)
    .then(({ compiled, model }) => {
      memoryCache.set(key, compiled);
      ruleCacheModel.save(key, text, compiled, model)
        .catch((err) => console.error('rule cache save failed:', err.message));
      return compiled;
    })
    .finally(() => inFlight.delete(key));
  inFlight.set(key, promise);
  return promise;
};

const byPriorityThenId = (a, b) => {
  if (a.priority !== b.priority) return a.priority - b.priority;
  if (a.id === b.id) return 0;
  return a.id < b.id ? -1 : 1; // code-point order
};

/**
 * Compiles every enabled rule in parallel. A rule that cannot be compiled is left out
 * (we never answer 422: the expected answer to a ruleset is always ACK).
 */
const compileRuleset = async (ruleset) => {
  const deadline = Date.now() + config.compileBudgetMs;
  const enabled = ruleset.rules.filter((rule) => rule && rule.enabled === true);

  const compiled = await Promise.all(enabled.map(async (rule) => {
    try {
      const body = await compileText(String(rule.text), deadline);
      return { id: rule.id, priority: rule.priority, ...body };
    } catch (err) {
      console.error(`Could not compile rule ${rule.id}: ${err.message}`);
      return null;
    }
  }));

  return {
    version: ruleset.version,
    default: ruleset.default,
    rules: compiled.filter(Boolean).sort(byPriorityThenId),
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

module.exports = { compileRuleset, compileText, warmCache, primeCache };
