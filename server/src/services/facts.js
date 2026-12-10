// Facts a rule can read (Rule Language §1.5, §1.6, §2): event fields, built-in facts, features.
// A fact that is missing is returned as `undefined`.
const { isMoneyOut, MONEY_OUT_TYPES } = require('../constants/domain');
const {
  dhakaHour, dhakaDayNumber, dateDayNumber, wholeMinutesBetween, MINUTE_MS,
} = require('../utils/time');

const present = (v) => v !== undefined && v !== null;

// --- Event fields: event.<dotted path> ----------------------------------------------------------

const readPath = (obj, path) => {
  let value = obj;
  for (const part of path.split('.')) {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined;
    value = value[part];
  }
  return present(value) ? value : undefined;
};

// --- Feature keys: the value shared by a past event and the current one -------------------------

const KEYS = {
  account: (e) => e.account_id,
  customer: (e) => e.customer?.id,
  card: (e) => e.card_id,
  device: (e) => e.device_id,
  payee: (e) => e.counterparty?.account_id,
};

// --- Aggregations over the qualifying events (ordered oldest → newest) --------------------------

const amountsOf = (events) => events.map((e) => e.amount).filter((a) => typeof a === 'number');

// "Values of different types differ": key the set by type and value.
const distinctBy = (field) => (events) => {
  const values = new Set();
  for (const e of events) {
    const v = readPath(e, field);
    if (present(v)) values.add(`${typeof v}:${JSON.stringify(v)}`);
  }
  return values.size;
};

const AGG = {
  count: (events) => events.length,
  sum: (events) => amountsOf(events).reduce((total, a) => total + a, 0),
  max: (events) => {
    const amounts = amountsOf(events);
    return amounts.length ? Math.max(...amounts) : undefined;
  },
  distinct: distinctBy,
};

// --- Feature table (Rule Language §2, "Features") -----------------------------------------------
// types: event types that count · key: shared with the current event · window: minutes (inclusive)
// current: the current event also counts if it qualifies · filter: extra condition on an event

const OUT = MONEY_OUT_TYPES;
const failedLogin = (e) => e.success === false;
const successfulLogin = (e) => e.success === true;

const windowed = (types, key, window, agg, options = {}) => ({
  kind: 'window', types, key, window, agg, current: false, filter: null, ...options,
});
const latest = (types, key, pick, filter = null) => ({ kind: 'latest', types, key, pick, filter });

const FEATURES = {
  'f.agents_90m': windowed(['MFS_CASHOUT'], 'account', 90, AGG.distinct('agent_id'), { current: true }),
  'f.bills_20m': windowed(['BILL_PAY'], 'account', 20, AGG.count),
  'f.card_30m': windowed(['CARD_TXN'], 'card', 30, AGG.count),
  'f.card_cnt_5m': windowed(['CARD_TXN'], 'card', 5, AGG.count),
  'f.card_count_10m': windowed(['CARD_TXN'], 'card', 10, AGG.count),
  'f.card_max_120m': windowed(['CARD_TXN'], 'card', 120, AGG.max, { current: true }),
  'f.card_max_30m': windowed(['CARD_TXN'], 'card', 30, AGG.max),
  'f.card_txn_15m': windowed(['CARD_TXN'], 'card', 15, AGG.count),
  'f.cash_count_60m': windowed(['MFS_CASHOUT'], 'customer', 60, AGG.count),
  'f.cash_max_45m': windowed(['MFS_CASHOUT'], 'account', 45, AGG.max),
  'f.cashouts_10m': windowed(['MFS_CASHOUT'], 'account', 10, AGG.count),
  'f.cp_senders_30m': windowed(['TRANSFER'], 'payee', 30, AGG.distinct('account_id'), { current: true }),
  'f.cust_amt_60m': windowed(['TRANSFER', 'LOGIN'], 'customer', 60, AGG.sum),
  'f.dev_big_60m': windowed(['TRANSFER', 'MFS_CASHOUT'], 'device', 60, AGG.count, {
    filter: (e) => typeof e.amount === 'number' && e.amount >= 10000,
  }),
  'f.dev_fail_30m': windowed(['LOGIN'], 'device', 30, AGG.count, { filter: failedLogin }),
  'f.dev_people_60m': windowed(['LOGIN', 'TRANSFER'], 'device', 60, AGG.distinct('customer.id')),
  'f.devices_60m': windowed(['LOGIN'], 'customer', 60, AGG.distinct('device_id')),
  'f.failed_25m': windowed(['LOGIN'], 'customer', 25, AGG.count, { filter: failedLogin }),
  'f.last_memo': latest(['TRANSFER'], 'account', 'memo'),
  'f.last_out_memo': latest(['TRANSFER', 'MFS_CASHOUT'], 'account', 'memo'),
  'f.last_reset_method': latest(['PASSWORD_RESET'], 'customer', 'method'),
  'f.mins_since_device_change': latest(['DEVICE_CHANGE'], 'customer', 'minutes'),
  'f.mins_since_fail': latest(['LOGIN'], 'customer', 'minutes', failedLogin),
  'f.mins_since_login': latest(['LOGIN'], 'customer', 'minutes', successfulLogin),
  'f.mins_since_out': latest(OUT, 'account', 'minutes'),
  'f.mins_since_reset': latest(['PASSWORD_RESET'], 'customer', 'minutes'),
  'f.mins_since_sim_swap': latest(['SIM_SWAP'], 'customer', 'minutes'),
  'f.new_device': latest(['DEVICE_CHANGE'], 'customer', 'new_device_id'),
  'f.out_cnt_60m': windowed(OUT, 'account', 60, AGG.count),
  'f.out_new_sum_90m': windowed(['TRANSFER'], 'account', 90, AGG.sum, {
    filter: (e) => !present(e.counterparty?.first_seen),
  }),
  'f.out_sum_30m_inc': windowed(OUT, 'account', 30, AGG.sum, { current: true }),
  'f.payers_60m': windowed(['TRANSFER'], 'payee', 60, AGG.distinct('account_id')),
  'f.senders_15m': windowed(['TRANSFER'], 'payee', 15, AGG.distinct('account_id'), { current: true }),
  'f.senders_to_cp_60m': windowed(['TRANSFER'], 'payee', 60, AGG.distinct('account_id'), { current: true }),
  'f.small_card_10m': windowed(['CARD_TXN'], 'card', 10, AGG.count, {
    filter: (e) => typeof e.amount === 'number' && e.amount <= 100,
  }),
  'f.tr_max_60m': windowed(['TRANSFER'], 'account', 60, AGG.max),
};

for (const n of [20, 30, 45, 60]) {
  FEATURES[`f.failed_logins_${n}m`] = windowed(['LOGIN'], 'customer', n, AGG.count, { filter: failedLogin });
}
for (const n of [10, 15, 20, 25, 30]) {
  FEATURES[`f.out_count_${n}m`] = windowed(OUT, 'account', n, AGG.count);
}
for (const n of [15, 30, 60, 90]) {
  FEATURES[`f.out_sum_${n}m`] = windowed(OUT, 'account', n, AGG.sum);
}

const computeFeature = (def, ctx) => {
  const keyOf = KEYS[def.key];
  const keyValue = keyOf(ctx.event);
  if (!present(keyValue)) return undefined; // current event has no value at the key

  const qualifies = (e) => def.types.includes(e.type)
    && keyOf(e) === keyValue
    && (!def.filter || def.filter(e));

  if (def.kind === 'latest') {
    for (let i = ctx.history.length - 1; i >= 0; i -= 1) {
      const past = ctx.history[i];
      if (qualifies(past.event)) {
        if (def.pick === 'minutes') return wholeMinutesBetween(past.tsMs, ctx.tsMs);
        return readPath(past.event, def.pick);
      }
    }
    return undefined;
  }

  const fromMs = ctx.tsMs - def.window * MINUTE_MS;
  const matching = ctx.history
    .filter((past) => past.tsMs >= fromMs && past.tsMs <= ctx.tsMs && qualifies(past.event))
    .map((past) => past.event);
  if (def.current && qualifies(ctx.event)) matching.push(ctx.event);
  return def.agg(matching);
};

// --- Built-in facts (Rule Language §1.5 item 2) -------------------------------------------------

const BUILT_INS = {
  'account.balance': (ctx) => (isMoneyOut(ctx.event.type)
    ? ctx.session.getAccount(ctx.event.account_id)?.available
    : undefined),
  'txn.hour': (ctx) => (isMoneyOut(ctx.event.type) ? dhakaHour(ctx.tsMs) : undefined),
  'txn.geo_is_home': (ctx) => (isMoneyOut(ctx.event.type) && present(ctx.event.geo)
    ? ctx.event.geo === ctx.event.customer?.home_geo
    : undefined),
  'txn.amount_pct_of_monthly_avg': (ctx) => {
    if (!isMoneyOut(ctx.event.type)) return undefined;
    const avg = ctx.event.customer?.avg_monthly_out ?? 0;
    return Math.floor((ctx.event.amount * 100) / Math.max(1, avg));
  },
  'counterparty.is_new': (ctx) => (ctx.event.type === 'TRANSFER'
    ? ctx.event.counterparty.first_seen === null
    : undefined),
  'counterparty.first_seen_days': (ctx) => {
    const firstSeen = ctx.event.type === 'TRANSFER' ? ctx.event.counterparty.first_seen : null;
    return present(firstSeen)
      ? dhakaDayNumber(ctx.tsMs) - dateDayNumber(firstSeen)
      : undefined;
  },
  'counterparty.confirmed_fraud': (ctx) => (ctx.event.type === 'TRANSFER'
    ? ctx.session.confirmedFraudPayees.has(ctx.event.counterparty.account_id)
    : undefined),
  'counterparty.mins_since_beneficiary_add': (ctx) => {
    if (ctx.event.type !== 'TRANSFER') return undefined;
    const payee = ctx.event.counterparty.account_id;
    const customerId = ctx.event.customer?.id;
    for (let i = ctx.history.length - 1; i >= 0; i -= 1) {
      const { event, tsMs } = ctx.history[i];
      if (
        event.type === 'BENEFICIARY_ADD'
        && event.customer?.id === customerId
        && event.beneficiary?.account_id === payee
      ) {
        return wholeMinutesBetween(tsMs, ctx.tsMs);
      }
    }
    return undefined;
  },
};

// --- Public API ----------------------------------------------------------------------------------

/** Creates a memoised fact reader for one event. */
const createFactReader = ({ session, event, tsMs }) => {
  const ctx = { session, event, tsMs, history: session.history };
  const cache = new Map();

  return (name) => {
    if (cache.has(name)) return cache.get(name);
    let value;
    if (typeof name !== 'string') value = undefined;
    else if (name.startsWith('event.')) value = readPath(event, name.slice('event.'.length));
    else if (BUILT_INS[name]) value = BUILT_INS[name](ctx);
    else if (FEATURES[name]) value = computeFeature(FEATURES[name], ctx);
    else value = undefined; // not in the keyword table: missing
    cache.set(name, value);
    return value;
  };
};

const KNOWN_FACTS = [...Object.keys(BUILT_INS), ...Object.keys(FEATURES)];

module.exports = { createFactReader, KNOWN_FACTS };
