// Request validation (§7, §8.4). Returns null when valid, otherwise the error code to send with 400.
const {
  EVENT_TYPES, RAILS, ENTRY_MODES, VERDICTS, SEGMENTS, AGE_BANDS,
} = require('../constants/domain');
const { isValidTimestamp, isValidDate } = require('../utils/time');

const MISSING = 'MISSING_FIELD';
const INVALID = 'INVALID_FIELD';

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isAbsent = (v) => v === undefined || v === null;

// --- Field checkers: each returns null (ok) or an error code. -----------------------------------

const check = (predicate) => (v) => {
  if (isAbsent(v)) return MISSING;
  return predicate(v) ? null : INVALID;
};

const string = check((v) => typeof v === 'string');
const integer = check((v) => Number.isInteger(v));
const positiveInteger = check((v) => Number.isInteger(v) && v > 0);
const nonNegativeInteger = check((v) => Number.isInteger(v) && v >= 0);
const boolean = check((v) => typeof v === 'boolean');
const timestamp = check(isValidTimestamp);
const oneOf = (values) => check((v) => values.includes(v));

const optionalString = (v) => (isAbsent(v) || typeof v === 'string' ? null : INVALID);

// Checks an object against a { field: checker } schema, in schema order.
const objectOf = (schema) => (v) => {
  if (isAbsent(v)) return MISSING;
  if (!isPlainObject(v)) return INVALID;
  for (const [field, checker] of Object.entries(schema)) {
    const error = checker(v[field], v, field);
    if (error) return error;
  }
  return null;
};

const customer = objectOf({
  id: string,
  segment: oneOf(SEGMENTS),
  age_band: oneOf(AGE_BANDS),
  account_age_days: nonNegativeInteger,
  last_active_days: nonNegativeInteger,
  avg_monthly_out: nonNegativeInteger,
  home_geo: string,
});

// first_seen: the key is required, its value is a date or null.
const firstSeen = (v, parent, field) => {
  if (!(field in parent)) return MISSING;
  if (v === null) return null;
  return isValidDate(v) ? null : INVALID;
};

const counterparty = objectOf({
  account_id: string, bank: string, name: string, first_seen: firstSeen,
});
const beneficiary = objectOf({ account_id: string, bank: string, name: string });
const merchant = objectOf({ id: string, category: string, country: string });

const ruleset = (v) => {
  if (isAbsent(v)) return MISSING;
  if (!isPlainObject(v) || !Array.isArray(v.rules) || !isPlainObject(v.default)) return INVALID;
  return null;
};

const accountEntry = objectOf({ account_id: string, customer_id: string, balance: integer });
const accounts = (v) => {
  if (isAbsent(v)) return MISSING;
  if (!Array.isArray(v)) return INVALID;
  for (const entry of v) {
    const error = accountEntry(entry);
    if (error) return error === MISSING ? MISSING : INVALID;
  }
  return null;
};

const config = objectOf({
  night_start: timestamp,
  night_end: timestamp,
  hold_capacity_per_hour: nonNegativeInteger,
  gap_timeout_ms: nonNegativeInteger,
  accounts,
  rules: ruleset,
});

// --- Per-type schemas (§7.3) --------------------------------------------------------------------

const TYPE_SCHEMAS = {
  ANALYST_VERDICT: { ref_seq: positiveInteger, verdict: oneOf(VERDICTS) },
  BENEFICIARY_ADD: { customer, beneficiary },
  BILL_PAY: {
    customer, account_id: string, amount: positiveInteger, biller_category: string,
  },
  CARD_TXN: {
    customer, account_id: string, amount: positiveInteger, card_id: string, merchant,
    entry_mode: oneOf(ENTRY_MODES),
  },
  DEVICE_CHANGE: { customer, old_device_id: string, new_device_id: string },
  LOGIN: { customer, device_id: string, geo: string, success: boolean },
  MFS_CASHOUT: {
    customer, account_id: string, amount: positiveInteger, agent_id: string, geo: string,
    memo: optionalString,
  },
  PASSWORD_RESET: { customer, device_id: string, method: string },
  REMITTANCE_IN: {
    customer, account_id: string, amount: positiveInteger, source_country: string,
  },
  RULES_UPDATE: { rules: ruleset },
  SALARY_CREDIT: { customer, account_id: string, amount: positiveInteger, source: string },
  SESSION_END: {},
  SESSION_START: { config },
  SIM_SWAP: { customer },
  TRANSFER: {
    customer, account_id: string, amount: positiveInteger, rail: oneOf(RAILS),
    device_id: string, geo: string, counterparty, memo: optionalString,
  },
};

const envelope = objectOf({
  session_id: check((v) => typeof v === 'string' && v.length > 0),
  seq: positiveInteger,
  type: string,
});

/**
 * @param {object} event   parsed request body (already known to be a JSON object)
 * @param {(id: string) => object|undefined} findSession
 * @returns {string|null}  error code, or null when the event is valid
 */
const validateEvent = (event, findSession) => {
  const envelopeError = envelope(event);
  if (envelopeError) return envelopeError;
  if (!EVENT_TYPES.includes(event.type)) return 'UNKNOWN_TYPE';

  const timeError = timestamp(event.ts) || timestamp(event.received_at);
  if (timeError) return timeError;

  const session = findSession(event.session_id);
  if (!session && event.type !== 'SESSION_START') return 'UNKNOWN_SESSION';

  const fieldsError = objectOf(TYPE_SCHEMAS[event.type])(event);
  if (fieldsError) return fieldsError;

  if (session && event.account_id !== undefined && !session.hasAccount(event.account_id)) {
    return 'UNKNOWN_ACCOUNT';
  }
  if (
    session && event.type === 'TRANSFER' && event.rail === 'INTERNAL'
    && !session.hasAccount(event.counterparty.account_id)
  ) {
    return 'UNKNOWN_ACCOUNT';
  }
  return null;
};

module.exports = { validateEvent, isPlainObject };
