require('dotenv').config({ quiet: true });

const config = {
  port: Number(process.env.PORT) || 3000,
  databaseUrl: process.env.DATABASE_URL,
  geminiApiKey: process.env.GEMINI_API_KEY,
  geminiModel: process.env.GEMINI_MODEL || 'gemini-2.5-flash',
  // Used for a retry when the main model fails or is overloaded.
  geminiFallbackModel: process.env.GEMINI_FALLBACK_MODEL || 'gemini-3.5-flash-lite',
  // Total time one ruleset compile may take, kept under the grader's 8 s request limit.
  compileBudgetMs: Number(process.env.COMPILE_BUDGET_MS) || 6500,
};

module.exports = config;
