const config = require('./config');
const app = require('./app');
const migrate = require('./db/migrate');

const start = async () => {
  await migrate();
  app.listen(config.port, '0.0.0.0', () => console.log(`Listening on ${config.port}`));
};

start().catch((err) => {
  console.error('Failed to start server', err);
  process.exit(1);
});
