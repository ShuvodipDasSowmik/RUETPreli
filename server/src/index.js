const config = require('./config');
const app = require('./app');
const migrate = require('./db/migrate');
const { warmCache } = require('./services/ruleCompiler');

// One bad request must never take the process (and every night in memory) down.
process.on('unhandledRejection', (err) => console.error('Unhandled rejection', err));
process.on('uncaughtException', (err) => console.error('Uncaught exception', err));

// The database only holds the compile cache: the API runs without it.
const prepareCache = async () => {
  try {
    await migrate();
    const count = await warmCache();
    console.log(`Rule cache loaded: ${count} compiled rules`);
  } catch (err) {
    console.error('Rule cache unavailable, continuing without it:', err.message);
  }
};

const start = async () => {
  await prepareCache();
  app.listen(config.port, '0.0.0.0', () => console.log(`Listening on ${config.port}`));
};

start();
