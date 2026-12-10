require('dotenv').config({ quiet: true });

const config = {
  port: Number(process.env.PORT) || 3000,
  databaseUrl: process.env.DATABASE_URL,
  geminiApiKey: process.env.GEMINI_API_KEY,
  // Tried in order; the next one is used when a model is rate-limited, overloaded or fails.
  // Each model has its own quota, so rotating also spreads load.
  geminiModels: (process.env.GEMINI_MODELS
    || 'gemini-3.5-flash-lite,gemini-2.5-flash,gemini-2.5-flash-lite,gemini-flash-latest')
    .split(',').map((m) => m.trim()).filter(Boolean),
  // Total time one ruleset compile may take. The grader allows 8 s per request, and a RULES_UPDATE
  // may first wait out a gap timeout (1.5 s) before it is processed, so keep a wide margin.
  compileBudgetMs: Number(process.env.COMPILE_BUDGET_MS) || 5000,
};

module.exports = config;
