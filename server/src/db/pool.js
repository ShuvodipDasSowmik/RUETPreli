const { Pool } = require('pg');
const config = require('../config');

// The database is optional: it only persists the rule-compile cache.
const pool = config.databaseUrl
  ? new Pool({
    connectionString: config.databaseUrl,
    max: 5,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 5000,
    keepAlive: true,
  })
  : null;

if (pool) pool.on('error', (err) => console.error('Unexpected Postgres pool error', err.message));

const query = (text, params) => {
  if (!pool) return Promise.reject(new Error('DATABASE_URL is not set'));
  return pool.query(text, params);
};

module.exports = { pool, query };
