// Built-in facts and history features (Rule Language §1.5, §1.6, §2).
//
// History is every valid, non-duplicate event already processed in the night, in seq order,
// whatever decision it got. "In the W minutes before this event" means ts in [t - W, t].
// Minutes "since" are whole minutes rounded down.
import { dhakaHour, dhakaDay, parseDate } from "./time.js";
import { MONEY_OUT } from "./validate.js";

const OUT4 = ["TRANSFER", "MFS_CASHOUT", "CARD_TXN", "BILL_PAY"];

// Key extractors shared by the current event and history events.
const KEYS = {
  account: (e) => e.account_id,
  customer: (e) => e.customer?.id,
  card: (e) => e.card_id,
  device: (e) => e.device_id,
  payee: (e) => e.counterparty?.account_id,
};

const amountOf = (e) => (typeof e.amount === "number" ? e.amount : undefined);
const valKey = (v) => `${typeof v}:${v}`; // values of different types differ

// Feature specs.
//   kind: count | distinct | sum | max | latest (value of latest) | since (minutes since latest)
//   types: event types that count; key: KEYS name; win: window minutes (latest/since: none)
//   inc: current event also counts if it qualifies; filter: extra predicate on the past event
//   field: value read for distinct / latest
const SPECS = {};
function def(name, spec) { SPECS[name] = spec; }

def("f.agents_90m", { kind: "distinct", types: ["MFS_CASHOUT"], key: "account", win: 90, inc: true, field: (e) => e.agent_id });
def("f.bills_20m", { kind: "count", types: ["BILL_PAY"], key: "account", win: 20 });
def("f.card_30m", { kind: "count", types: ["CARD_TXN"], key: "card", win: 30 });
def("f.card_cnt_5m", { kind: "count", types: ["CARD_TXN"], key: "card", win: 5 });
def("f.card_count_10m", { kind: "count", types: ["CARD_TXN"], key: "card", win: 10 });
def("f.card_max_120m", { kind: "max", types: ["CARD_TXN"], key: "card", win: 120, inc: true });
def("f.card_max_30m", { kind: "max", types: ["CARD_TXN"], key: "card", win: 30 });
def("f.card_txn_15m", { kind: "count", types: ["CARD_TXN"], key: "card", win: 15 });
def("f.cash_count_60m", { kind: "count", types: ["MFS_CASHOUT"], key: "customer", win: 60 });
def("f.cash_max_45m", { kind: "max", types: ["MFS_CASHOUT"], key: "account", win: 45 });
def("f.cashouts_10m", { kind: "count", types: ["MFS_CASHOUT"], key: "account", win: 10 });
def("f.cp_senders_30m", { kind: "distinct", types: ["TRANSFER"], key: "payee", win: 30, inc: true, field: (e) => e.account_id });
def("f.cust_amt_60m", { kind: "sum", types: ["TRANSFER", "LOGIN"], key: "customer", win: 60 });
def("f.dev_big_60m", { tag: "big", kind: "count", types: ["TRANSFER", "MFS_CASHOUT"], key: "device", win: 60, filter: (e) => typeof e.amount === "number" && e.amount >= 10000 });
def("f.dev_fail_30m", { tag: "failed", kind: "count", types: ["LOGIN"], key: "device", win: 30, filter: (e) => e.success === false });
def("f.dev_people_60m", { kind: "distinct", types: ["LOGIN", "TRANSFER"], key: "device", win: 60, field: (e) => e.customer?.id });
def("f.devices_60m", { kind: "distinct", types: ["LOGIN"], key: "customer", win: 60, field: (e) => e.device_id });
def("f.failed_25m", { tag: "failed", kind: "count", types: ["LOGIN"], key: "customer", win: 25, filter: (e) => e.success === false });
for (const n of [20, 30, 45, 60]) {
  def(`f.failed_logins_${n}m`, { tag: "failed", kind: "count", types: ["LOGIN"], key: "customer", win: n, filter: (e) => e.success === false });
}
def("f.last_memo", { kind: "latest", types: ["TRANSFER"], key: "account", field: (e) => e.memo });
def("f.last_out_memo", { kind: "latest", types: ["TRANSFER", "MFS_CASHOUT"], key: "account", field: (e) => e.memo });
def("f.last_reset_method", { kind: "latest", types: ["PASSWORD_RESET"], key: "customer", field: (e) => e.method });
def("f.mins_since_device_change", { kind: "since", types: ["DEVICE_CHANGE"], key: "customer" });
def("f.mins_since_fail", { tag: "failed", kind: "since", types: ["LOGIN"], key: "customer", filter: (e) => e.success === false });
def("f.mins_since_login", { tag: "success", kind: "since", types: ["LOGIN"], key: "customer", filter: (e) => e.success === true });
def("f.mins_since_out", { kind: "since", types: OUT4, key: "account" });
def("f.mins_since_reset", { kind: "since", types: ["PASSWORD_RESET"], key: "customer" });
def("f.mins_since_sim_swap", { kind: "since", types: ["SIM_SWAP"], key: "customer" });
def("f.new_device", { kind: "latest", types: ["DEVICE_CHANGE"], key: "customer", field: (e) => e.new_device_id });
def("f.out_cnt_60m", { kind: "count", types: OUT4, key: "account", win: 60 });
for (const n of [10, 15, 20, 25, 30]) {
  def(`f.out_count_${n}m`, { kind: "count", types: OUT4, key: "account", win: n });
}
def("f.out_new_sum_90m", { tag: "newpayee", kind: "sum", types: ["TRANSFER"], key: "account", win: 90, filter: (e) => e.counterparty?.first_seen === undefined || e.counterparty?.first_seen === null });
def("f.out_sum_30m_inc", { kind: "sum", types: OUT4, key: "account", win: 30, inc: true });
for (const n of [15, 30, 60, 90]) {
  def(`f.out_sum_${n}m`, { kind: "sum", types: OUT4, key: "account", win: n });
}
def("f.payers_60m", { kind: "distinct", types: ["TRANSFER"], key: "payee", win: 60, field: (e) => e.account_id });
def("f.senders_15m", { kind: "distinct", types: ["TRANSFER"], key: "payee", win: 15, inc: true, field: (e) => e.account_id });
def("f.senders_to_cp_60m", { kind: "distinct", types: ["TRANSFER"], key: "payee", win: 60, inc: true, field: (e) => e.account_id });
def("f.small_card_10m", { tag: "small", kind: "count", types: ["CARD_TXN"], key: "card", win: 10, filter: (e) => typeof e.amount === "number" && e.amount <= 100 });
def("f.tr_max_60m", { kind: "max", types: ["TRANSFER"], key: "account", win: 60 });

export const FEATURE_NAMES = new Set(Object.keys(SPECS));
export const FEATURE_SPECS = SPECS;
export const BUILTIN_NAMES = new Set([
  "account.balance", "txn.hour", "txn.geo_is_home", "txn.amount_pct_of_monthly_avg",
  "counterparty.is_new", "counterparty.first_seen_days", "counterparty.confirmed_fraud",
  "counterparty.mins_since_beneficiary_add",
]);

// Compute one feature. history: array of {event, t} in seq order (earlier events only).
function computeFeature(spec, cur, curT, history) {
  const key = KEYS[spec.key](cur);
  if (key === undefined || key === null) return undefined; // current event has no value at the key
  const types = spec.types;
  const qualifies = (e) =>
    types.includes(e.type) && KEYS[spec.key](e) === key && (!spec.filter || spec.filter(e));

  if (spec.kind === "latest" || spec.kind === "since") {
    for (let i = history.length - 1; i >= 0; i--) {
      const h = history[i];
      if (!qualifies(h.event)) continue;
      if (spec.kind === "since") return Math.floor((curT - h.t) / 60);
      const v = spec.field(h.event);
      return v === null ? undefined : v;
    }
    return undefined;
  }

  const lo = curT - spec.win * 60;
  const items = [];
  for (const h of history) {
    if (h.t >= lo && h.t <= curT && qualifies(h.event)) items.push(h.event);
  }
  if (spec.inc && qualifies(cur)) items.push(cur);

  switch (spec.kind) {
    case "count":
      return items.length;
    case "distinct": {
      const s = new Set();
      for (const e of items) {
        const v = spec.field(e);
        if (v !== undefined && v !== null) s.add(valKey(v));
      }
      return s.size;
    }
    case "sum": {
      let total = 0;
      for (const e of items) { const a = amountOf(e); if (a !== undefined) total += a; }
      return total;
    }
    case "max": {
      let best;
      for (const e of items) { const a = amountOf(e); if (a !== undefined && (best === undefined || a > best)) best = a; }
      return best;
    }
  }
  return undefined;
}

// Compute a built-in fact. ctx: { available, fraudPayees }.
function computeBuiltin(name, cur, curT, history, ctx) {
  const isOut = MONEY_OUT.has(cur.type);
  const isTransfer = cur.type === "TRANSFER";
  switch (name) {
    case "account.balance":
      return isOut ? ctx.available : undefined;
    case "txn.hour":
      return isOut ? dhakaHour(curT) : undefined;
    case "txn.geo_is_home":
      if (!isOut || typeof cur.geo !== "string") return undefined;
      return cur.geo === cur.customer?.home_geo;
    case "txn.amount_pct_of_monthly_avg": {
      if (!isOut) return undefined;
      const avg = cur.customer?.avg_monthly_out;
      return Math.floor((cur.amount * 100) / Math.max(1, typeof avg === "number" ? avg : 0));
    }
    case "counterparty.is_new":
      return isTransfer ? cur.counterparty.first_seen === null : undefined;
    case "counterparty.first_seen_days": {
      if (!isTransfer || cur.counterparty.first_seen === null) return undefined;
      return dhakaDay(curT) - parseDate(cur.counterparty.first_seen);
    }
    case "counterparty.confirmed_fraud":
      return isTransfer ? ctx.fraudPayees.has(cur.counterparty.account_id) : undefined;
    case "counterparty.mins_since_beneficiary_add": {
      if (!isTransfer) return undefined;
      const payee = cur.counterparty.account_id;
      const cust = cur.customer?.id;
      for (let i = history.length - 1; i >= 0; i--) {
        const e = history[i].event;
        if (e.type === "BENEFICIARY_ADD" && e.customer?.id === cust && e.beneficiary?.account_id === payee) {
          return Math.floor((curT - history[i].t) / 60);
        }
      }
      return undefined;
    }
  }
  return undefined;
}

// Read the value of an event field by dotted path. Missing (absent or null) -> undefined.
function eventPath(cur, path) {
  let v = cur;
  for (const part of path.split(".")) {
    if (v === null || typeof v !== "object" || Array.isArray(v)) return undefined;
    v = v[part];
  }
  return v === null ? undefined : v;
}

// Returns a resolver fact(name) -> value | undefined, memoised per event.
export function makeFactResolver(cur, curT, history, ctx) {
  const cache = new Map();
  return (name) => {
    if (cache.has(name)) return cache.get(name);
    let v;
    if (typeof name !== "string") v = undefined;
    else if (name.startsWith("event.")) v = eventPath(cur, name.slice(6));
    else if (SPECS[name]) v = computeFeature(SPECS[name], cur, curT, history);
    else if (BUILTIN_NAMES.has(name)) v = computeBuiltin(name, cur, curT, history, ctx);
    else v = undefined; // anything the keyword table does not define is missing
    cache.set(name, v);
    return v;
  };
}

// Is this keyword reported in `facts`? (features and built-ins, not event.* fields)
export function isReportedFact(name) {
  return FEATURE_NAMES.has(name) || BUILTIN_NAMES.has(name);
}
