// Request validation (Problem Statement §7, §8.4).
// validateEvent returns null when the event is valid, or an error code string.
// Session-dependent checks (UNKNOWN_SESSION, UNKNOWN_ACCOUNT) are done in session.js.
import { parseTs, parseDate } from "./time.js";

export const EVENT_TYPES = new Set([
  "ANALYST_VERDICT", "BENEFICIARY_ADD", "BILL_PAY", "CARD_TXN", "DEVICE_CHANGE",
  "LOGIN", "MFS_CASHOUT", "PASSWORD_RESET", "REMITTANCE_IN", "RULES_UPDATE",
  "SALARY_CREDIT", "SESSION_END", "SESSION_START", "SIM_SWAP", "TRANSFER",
]);
export const MONEY_IN = new Set(["SALARY_CREDIT", "REMITTANCE_IN"]);
export const MONEY_OUT = new Set(["TRANSFER", "MFS_CASHOUT", "CARD_TXN", "BILL_PAY"]);

const RAILS = new Set(["NPSB", "BEFTN", "RTGS", "INTERNAL"]);
const SEGMENTS = new Set(["STUDENT", "SALARIED", "BUSINESS", "ELDERLY", "EXPAT_FAMILY", "GENERAL"]);
const AGE_BANDS = new Set(["18-25", "26-35", "36-45", "46-59", "60+"]);
const ENTRY_MODES = new Set(["ONLINE", "POS"]);
const VERDICTS = new Set(["FRAUD", "LEGIT"]);

const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const isInt = (v) => typeof v === "number" && Number.isInteger(v);
const isStr = (v) => typeof v === "string";

// Field checkers: return true if the (present, non-null) value is valid.
const str = isStr;
const posInt = (v) => isInt(v) && v > 0;
const nonNegInt = (v) => isInt(v) && v >= 0;
const ts = (v) => parseTs(v) !== null;
const bool = (v) => typeof v === "boolean";
const oneOf = (set) => (v) => isStr(v) && set.has(v);

class Invalid extends Error {
  constructor(code) { super(code); this.code = code; }
}

// Check a required field of obj: absent or null -> MISSING_FIELD; check fails -> INVALID_FIELD.
function req(obj, key, check) {
  const v = obj[key];
  if (v === undefined || v === null) throw new Invalid("MISSING_FIELD");
  if (!check(v)) throw new Invalid("INVALID_FIELD");
  return v;
}

function block(obj, key, fields) {
  const b = req(obj, key, isObj);
  for (const [k, check] of fields) req(b, k, check);
  return b;
}

const CUSTOMER = [
  ["id", str], ["segment", oneOf(SEGMENTS)], ["age_band", oneOf(AGE_BANDS)],
  ["account_age_days", nonNegInt], ["last_active_days", nonNegInt],
  ["avg_monthly_out", nonNegInt], ["home_geo", str],
];

function checkCounterparty(e) {
  const cp = block(e, "counterparty", [["account_id", str], ["bank", str], ["name", str]]);
  if (!("first_seen" in cp)) throw new Invalid("MISSING_FIELD");
  if (cp.first_seen !== null && parseDate(cp.first_seen) === null) throw new Invalid("INVALID_FIELD");
}

function checkMemo(e) {
  if (e.memo !== undefined && e.memo !== null && !isStr(e.memo)) throw new Invalid("INVALID_FIELD");
}

function checkConfig(e) {
  const c = req(e, "config", isObj);
  req(c, "night_start", ts);
  req(c, "night_end", ts);
  req(c, "hold_capacity_per_hour", nonNegInt);
  req(c, "gap_timeout_ms", nonNegInt);
  const accounts = req(c, "accounts", Array.isArray);
  for (const a of accounts) {
    if (!isObj(a)) throw new Invalid("INVALID_FIELD");
    req(a, "account_id", str);
    req(a, "customer_id", str);
    req(a, "balance", isInt);
  }
  req(c, "rules", isObj);
}

const TYPE_CHECKS = {
  ANALYST_VERDICT: (e) => { req(e, "ref_seq", posInt); req(e, "verdict", oneOf(VERDICTS)); },
  BENEFICIARY_ADD: (e) => {
    block(e, "customer", CUSTOMER);
    block(e, "beneficiary", [["account_id", str], ["bank", str], ["name", str]]);
  },
  BILL_PAY: (e) => {
    block(e, "customer", CUSTOMER); req(e, "account_id", str); req(e, "amount", posInt);
    req(e, "biller_category", str);
  },
  CARD_TXN: (e) => {
    block(e, "customer", CUSTOMER); req(e, "account_id", str); req(e, "amount", posInt);
    req(e, "card_id", str);
    block(e, "merchant", [["id", str], ["category", str], ["country", str]]);
    req(e, "entry_mode", oneOf(ENTRY_MODES));
  },
  DEVICE_CHANGE: (e) => {
    block(e, "customer", CUSTOMER); req(e, "old_device_id", str); req(e, "new_device_id", str);
  },
  LOGIN: (e) => {
    block(e, "customer", CUSTOMER); req(e, "device_id", str); req(e, "geo", str); req(e, "success", bool);
  },
  MFS_CASHOUT: (e) => {
    block(e, "customer", CUSTOMER); req(e, "account_id", str); req(e, "amount", posInt);
    req(e, "agent_id", str); req(e, "geo", str); checkMemo(e);
  },
  PASSWORD_RESET: (e) => {
    block(e, "customer", CUSTOMER); req(e, "device_id", str); req(e, "method", str);
  },
  REMITTANCE_IN: (e) => {
    block(e, "customer", CUSTOMER); req(e, "account_id", str); req(e, "amount", posInt);
    req(e, "source_country", str);
  },
  RULES_UPDATE: (e) => { req(e, "rules", isObj); },
  SALARY_CREDIT: (e) => {
    block(e, "customer", CUSTOMER); req(e, "account_id", str); req(e, "amount", posInt);
    req(e, "source", str);
  },
  SESSION_END: () => {},
  SESSION_START: checkConfig,
  SIM_SWAP: (e) => { block(e, "customer", CUSTOMER); },
  TRANSFER: (e) => {
    block(e, "customer", CUSTOMER); req(e, "account_id", str); req(e, "amount", posInt);
    req(e, "rail", oneOf(RAILS)); req(e, "device_id", str); req(e, "geo", str);
    checkCounterparty(e); checkMemo(e);
  },
};

// Envelope checks that do not depend on the type's own fields.
export function validateEnvelope(e) {
  try {
    if (!isObj(e)) return "MALFORMED_JSON";
    req(e, "session_id", str);
    req(e, "seq", posInt);
    req(e, "type", str);
    req(e, "ts", ts);
    req(e, "received_at", ts);
    if (!EVENT_TYPES.has(e.type)) return "UNKNOWN_TYPE";
    return null;
  } catch (err) {
    if (err instanceof Invalid) return err.code;
    throw err;
  }
}

export function validateFields(e) {
  try {
    TYPE_CHECKS[e.type](e);
    return null;
  } catch (err) {
    if (err instanceof Invalid) return err.code;
    throw err;
  }
}
