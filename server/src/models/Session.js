// All state of one simulated night (one session_id). Kept in memory.

const EMPTY_RULESET = Object.freeze({
  version: null,
  default: { decision: 'APPROVE', reason: 'NONE' },
  rules: [],
});

class Session {
  constructor(id, config) {
    this.id = id;
    this.config = config;
    this.gapTimeoutMs = config.gap_timeout_ms;
    this.holdCapacityPerHour = config.hold_capacity_per_hour;

    // account_id -> { accountId, customerId, available, frozen }
    this.accounts = new Map(
      config.accounts.map((a) => [a.account_id, {
        accountId: a.account_id, customerId: a.customer_id, available: a.balance, frozen: false,
      }]),
    );

    this.ruleset = EMPTY_RULESET; // compiled ruleset in force

    // Ordering (see services/sequencer.js)
    this.nextSeq = 1; // the next seq to process
    this.pending = new Map(); // seq -> { event, key, waiters: [resolve] }
    this.responses = new Map(); // seq -> { key, result }  (answered events, for duplicates)
    this.draining = false;
    this.gapTimer = null;

    // Bank state
    this.history = []; // processed events in seq order: { event, tsMs }
    this.eventsBySeq = new Map(); // seq -> processed event
    this.holds = new Map(); // seq of held event -> { accountId, amount, creditTo, open }
    this.holdsUsedPerHour = new Map(); // Dhaka hour bucket -> count of final HOLDs
    this.confirmedFraudPayees = new Set(); // counterparty.account_id values

    this.touch();
  }

  touch() {
    this.lastActivityAt = Date.now();
  }

  hasAccount(accountId) {
    return this.accounts.has(accountId);
  }

  getAccount(accountId) {
    return this.accounts.get(accountId);
  }
}

module.exports = Session;
