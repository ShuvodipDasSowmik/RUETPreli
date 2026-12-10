// Persistent cache of compiled rules (Neon). Failures are logged, never fatal.
const { pool, query } = require('../db/pool');

const loadAll = async () => {
  if (!pool) return [];
  const { rows } = await query('SELECT cache_key, compiled FROM rule_cache');
  return rows;
};

const save = async (cacheKey, ruleText, compiled, model) => {
  if (!pool) return;
  await query(
    `INSERT INTO rule_cache (cache_key, rule_text, compiled, model)
     VALUES ($1, $2, $3, $4) ON CONFLICT (cache_key) DO NOTHING`,
    [cacheKey, ruleText, JSON.stringify(compiled), model],
  );
};

module.exports = { loadAll, save };
