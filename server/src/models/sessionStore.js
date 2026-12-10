// In-memory registry of nights. One process, one instance: see PLAN.md.
const Session = require('./Session');

const IDLE_EXPIRY_MS = 60 * 60 * 1000; // drop nights idle for an hour
const SWEEP_INTERVAL_MS = 5 * 60 * 1000;

const sessions = new Map();

const find = (id) => sessions.get(id);

const create = (id, config) => {
  const session = new Session(id, config);
  sessions.set(id, session);
  return session;
};

const sweepIdle = () => {
  const cutoff = Date.now() - IDLE_EXPIRY_MS;
  for (const [id, session] of sessions) {
    const busy = session.draining || session.pending.size > 0;
    if (!busy && session.lastActivityAt < cutoff) sessions.delete(id);
  }
};

setInterval(sweepIdle, SWEEP_INTERVAL_MS).unref();

module.exports = { find, create, size: () => sessions.size };
