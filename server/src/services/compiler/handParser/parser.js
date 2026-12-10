// Hand-written compiler from the desk's spoken English to exact rules (Rule Language §1, §1.7, §2).
//
// Pipeline for one rule text:
//   1. normalise: pull out "quoted values", lower-case, collapse lists of event kinds;
//   2. read the outcome (decision, reason, freeze, stop) and cut it out of the text;
//   3. parse the remaining condition into all / any / not groups;
//   4. turn every leaf clause into { fact, op, value } using the keyword table.
import { FEATURE_SPECS } from "./features.js";

export class CompileError extends Error {}

// ---------------------------------------------------------------- normalisation

const KIND_WORD =
  "(?:outgoing payments?|transfers?|mfs cash-?outs?|cash-?outs?|card payments?|bill payments?|log-?ins?|logins?)";
const KIND_LIST_RE = new RegExp(`${KIND_WORD}(?:(?:\\s*,\\s*(?:or\\s+|and\\s+)?|\\s+or\\s+|\\s+and\\s+)${KIND_WORD})+`, "g");

function normalise(text) {
  const values = [];
  let s = text.replace(/[“”]/g, '"').replace(/[‘’]/g, "'");
  // Quoted open-text values keep their exact case and spacing.
  s = s.replace(/"([^"]*)"/g, (_, v) => { values.push(v); return ` §${values.length - 1}§ `; });
  s = s.toLowerCase();
  // Parenthesised remarks: keep their words, drop the punctuation that would split clauses.
  s = s.replace(/\(([^)]*)\)/g, (_, inner) => ` ${inner.replace(/,/g, " ").replace(/\bor\b/g, "/").replace(/\band\b/g, "/")} `);
  // "transfers, MFS cash-outs, card payments or bill payments" -> one slash-joined token.
  s = s.replace(KIND_LIST_RE, (m) => m.replace(/\s*,\s*(?:or\s+|and\s+)?|\s+or\s+|\s+and\s+/g, "/"));
  // Lists of quoted values -> one list token ¤k¤.
  const lists = [];
  // Number lists after "one of" / "none of": "is one of these: 22, 23" (also a single number).
  s = s.replace(/(\b(?:one|none) of(?: these| the following)?:?\s*)(-?\d+(?:\s*(?:,\s*(?:or\s+|and\s+)?|\bor\s+|\band\s+)-?\d+)*)(?![\w-])/g, (m, pre, body) => {
    lists.push(body.split(/\s*(?:,\s*(?:or\s+|and\s+)?|\bor\s+|\band\s+)/).map(Number));
    return `${pre}¤${lists.length - 1}¤`;
  });
  // Unquoted enum lists after "one of" / "none of": "is one of RTGS, BEFTN or NPSB".
  const ENUM = "(?:npsb|beftn|rtgs|internal|online|pos|student|salaried|business|elderly|expat_family|expat family|general|18-25|26-35|36-45|46-59|60\\+|fraud|legit|" +
    "analyst_verdict|beneficiary_add|bill_pay|card_txn|device_change|login|mfs_cashout|password_reset|remittance_in|rules_update|salary_credit|session_end|session_start|sim_swap|transfer)";
  s = s.replace(new RegExp(`(\\b(?:one|none) of(?: these| the following)?:?\\s*)(${ENUM}(?:\\s*(?:,\\s*(?:or\\s+|and\\s+)?|\\bor\\s+|\\band\\s+)${ENUM})*)(?![\\w-])`, "g"), (m, pre, body) => {
    const items = body.split(/\s*(?:,\s*(?:or\s+|and\s+)?|\bor\s+|\band\s+)/).map((x) => x.trim().replace(/ /g, "_").toUpperCase());
    lists.push(items);
    return `${pre}¤${lists.length - 1}¤`;
  });
  s = s.replace(/§(\d+)§(?:\s*(?:,\s*(?:and|or)?|and|or)\s*§\d+§)*/g, (m) => {
    const items = [...m.matchAll(/§(\d+)§/g)].map((x) => values[Number(x[1])]);
    lists.push(items);
    return `¤${lists.length - 1}¤`;
  });
  // Commas that belong to a leaf, not to a list.
  s = s.replace(/any of these\s*,\s*ignoring case\s*:?/g, "any of these ignoring case:");
  const INC = "(counting this one|this (?:one|transfer|payment|event|cash-?out|card payment|login) included|including this one|including the current one|this one counts too|this one too|this one as well|both ends included)";
  s = s.replace(new RegExp(`\\s*,\\s*${INC}\\s*,?`, "g"), " $1");
  s = s.replace(/,?\s*which is (?:never|always) true/g, "");
  // Protect comparison phrases that contain "or" from the list splitter.
  s = s.replace(/\bor (more|less|fewer|greater|higher|above|longer|older|lower|below|shorter|under|earlier|over)\b/g, "or_$1");
  s = s.replace(/\bmissing or null\b/g, "missing_or_null");
  s = s.replace(/\s+/g, " ").trim();
  return { s, lists };
}

// ---------------------------------------------------------------- outcome

const REASONS = [
  ["social engineering scam", "SOCIAL_ENGINEERING_SCAM"],
  ["dormant reactivation", "DORMANT_REACTIVATION"],
  ["account takeover", "ACCOUNT_TAKEOVER"],
  ["mule activity", "MULE_ACTIVITY"],
  ["card testing", "CARD_TESTING"],
  ["no fraud reason", "NONE"],
];

const OUTCOME_CUTS = [
  /(?:,?\s*(?:and|then|so)\s+)?(?:approve|hold|decline)[a-z]*\s+(?:(?:it|this|that|the)\s*(?:payment|transfer|event|transaction|one|cash-?out|request)?)?(?:\s+for (?:the )?analysts?(?: to review)?)?(?:\s+(?:as|for)\s+(?:an?\s+)?(?:social engineering scam|dormant reactivation|account takeover|mule activity|card testing)|\s+with no fraud reason)?/g,
  /(?:,?\s*(?:and|then)\s+)?(?:as|for)\s+(?:an?\s+)?(?:social engineering scam|dormant reactivation|account takeover|mule activity|card testing)/g,
  /(?:,?\s*(?:and|then)\s+)?with no fraud reason/g,
  /(?:,?\s*(?:and|then)\s+)?(?:also\s+)?freez[a-z]*\s+the account/g,
  /(?:,?\s*(?:and|then)\s+)?(?:don't|do not|dont|never)\s+check any further rules/g,
  /(?:,?\s*(?:and|then)\s+)?keep checking the rest/g,
  /\b(?:once|if|when) (?:that|this|it) (?:matches|happens|is the case)\s*,?/g,
  /\bin that case\s*,?/g,
  /,?\s*for (?:the )?analysts?(?: to review)?/g,
  /\b(?:this|that|it) (?:rule )?(?:applies|happens|is the case|matches|should happen) (?:when|if|whenever)\b/g,
];

function readOutcome(s) {
  const dm = /\b(approv[a-z]*|hold|held|declin[a-z]*)\b/.exec(s);
  if (!dm) throw new CompileError("no decision word");
  const w = dm[1];
  const decision = w.startsWith("approv") ? "APPROVE" : w.startsWith("declin") ? "DECLINE" : "HOLD";
  let reason = null;
  for (const [phrase, code] of REASONS) if (s.includes(phrase)) { reason = code; break; }
  if (!reason) throw new CompileError("no reason");
  const freeze = /\bfreez/.test(s);
  let stop;
  if (/keep checking the rest/.test(s)) stop = false;
  else if (/further rules/.test(s)) stop = true;
  else throw new CompileError("no stop flag");
  let cond = s;
  for (const re of OUTCOME_CUTS) cond = cond.replace(re, " ");
  return { then: { decision, reason, freeze: decision === "DECLINE" ? freeze : false }, stop, cond };
}

// ---------------------------------------------------------------- condition structure

const AND_JOINERS = [
  /,?\s*and on top of (?:both of )?(?:those|that|these|this|them|all (?:of )?(?:those|these))\s*,?/g,
  /,?\s*and on top of (?:both|all) of (?:those|these)\s*,?/g,
  /,?\s*on top of (?:both of )?(?:those|that|these|this)\s*,?/g,
  /,?\s*and also\b/g,
  /,?\s*as well as\b/g,
  /,?\s*plus\b/g,
];

function cleanEdges(s) {
  let prev;
  do {
    prev = s;
    s = s.trim()
      .replace(/^[,;:.\s]+|[,;:.\s]+$/g, "")
      .replace(/^(?:if|when|whenever|that|and|then|so|but|also|only if|only when)\b\s*/i, "")
      .replace(/\s*\b(?:then|and)$/i, "");
  } while (s !== prev);
  return s;
}

const NUMBER_WORDS = { two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8 };

// Separators between list items, and the binary joiners of "both ... and" / "either ... or".
const SEP = {
  and: /\s*(?:;\s*(?:and\s+)?|,\s*(?:and\s+)?|\s+and\s+)/,
  or: /\s*(?:;\s*(?:or\s+)?|,\s*(?:or\s+)?|\s+or\s+)/,
};
const JOIN = { and: /\s*,?\s+and\s+/, or: /\s*,?\s+or\s+/ };

// Recursive descent over the condition text. Every parse function returns { cond, rest }.
// `stop` is the regex that ends a leaf (the separator of the enclosing list).
function parseItem(s, ctx, stop, depth) {
  if (depth > 12) throw new CompileError("too deep");
  s = cleanEdges(s);
  if (!s) throw new CompileError("empty condition");
  let m;
  if ((m = /^(?:it is not the case that|it's not the case that|it is not true that)\s*/.exec(s))) {
    const r = parseItem(s.slice(m[0].length), ctx, stop, depth + 1);
    return { cond: { not: r.cond }, rest: r.rest };
  }
  if ((m = /^(?:one|any(?: one)?) of an empty list[^,;]*|^any of no conditions[^,;]*/.exec(s))) {
    return { cond: { any: [] }, rest: s.slice(m[0].length) };
  }
  if ((m = /^all of an empty list[^,;]*|^all of no conditions[^,;]*/.exec(s))) {
    return { cond: { all: [] }, rest: s.slice(m[0].length) };
  }
  if ((m = /^(both|either)\s+/.exec(s))) {
    const conj = m[1] === "both" ? "and" : "or";
    const a = parseItem(s.slice(m[0].length), ctx, JOIN[conj], depth + 1);
    const j = JOIN[conj].exec(a.rest);
    if (!j || j.index !== 0) throw new CompileError(`unfinished ${m[1]}`);
    const b = parseItem(a.rest.slice(j[0].length), ctx, stop, depth + 1);
    return { cond: { [conj === "and" ? "all" : "any"]: [a.cond, b.cond] }, rest: b.rest };
  }
  const listIntro =
    /^(?:(all|each|both) of (?:these|the following|them)|(any(?: one)?|at least one|one or more|either) of (?:these|the following|them)|(two|three|four|five|six|seven|eight|\d+) (?:things|conditions))(?: (?:conditions|things))?(?: (?:come together|all hold|hold|are true|are all true|happen together|happen|is true|holds|apply|are met|is met))?\s*:?\s*/;
  if ((m = listIntro.exec(s))) {
    const conj = m[2] ? "or" : "and";
    const count = m[3] ? (NUMBER_WORDS[m[3]] || Number(m[3])) : Infinity;
    const r = parseList(s.slice(m[0].length), ctx, conj, count, depth + 1);
    return { cond: { [conj === "and" ? "all" : "any"]: r.items }, rest: r.rest };
  }
  // Leaf: up to the enclosing separator.
  const sm = stop ? stop.exec(s) : null;
  const text = sm ? s.slice(0, sm.index) : s;
  return { cond: parseLeaf(cleanEdges(text), ctx), rest: sm ? s.slice(sm.index) : "" };
}

function parseList(s, ctx, conj, count, depth) {
  const items = [];
  let rest = s;
  while (items.length < count) {
    rest = cleanEdges(rest);
    if (!rest) break;
    const r = parseItem(rest, ctx, SEP[conj], depth + 1);
    items.push(r.cond);
    rest = r.rest;
    const sep = SEP[conj].exec(rest);
    if (!sep || sep.index !== 0) break;
    if (items.length < count) rest = rest.slice(sep[0].length);
  }
  return { items, rest };
}

function parseCond(s, ctx) {
  const r = parseList(s, ctx, "and", Infinity, 0);
  let rest = cleanEdges(r.rest);
  const items = [...r.items];
  // Anything left (e.g. after a counted list) is joined with "and" at the top level.
  while (rest) {
    const more = parseList(rest, ctx, "and", Infinity, 0);
    if (!more.items.length) break;
    items.push(...more.items);
    rest = cleanEdges(more.rest);
  }
  if (items.length === 0) throw new CompileError("empty condition");
  return items.length === 1 ? items[0] : { all: items };
}

// ---------------------------------------------------------------- leaves

const NUM = "(-?\\d+)";
const UNIT = "(?:\\s*(?:taka|tk|minutes?|mins?|days?|percent|%|times?|hours?|payments?|logins?|transfers?|cash-?outs?|agents?|devices?|people|customers?|senders?|accounts?))*";

function hasKind(s, kind) {
  switch (kind) {
    case "TRANSFER": return /\btransfers?\b/.test(s);
    case "MFS_CASHOUT": return /cash-?\s?outs?\b|cashouts?\b|cashed out/.test(s);
    case "CARD_TXN": return /card (?:payments?|transactions?|txns?|charges?|purchases?)|card was used|uses? of the (?:same )?card|times the (?:same )?card/.test(s);
    case "BILL_PAY": return /bill (?:payments?|pays?)|\bbills?\b/.test(s);
    case "LOGIN": return /log-?ins?\b|logins?\b|log in|logged in|failed to log/.test(s);
  }
  return false;
}

function kindSet(s) {
  if (/outgoing payments?/.test(s)) return new Set(["TRANSFER", "MFS_CASHOUT", "CARD_TXN", "BILL_PAY"]);
  const out = new Set();
  for (const k of ["TRANSFER", "MFS_CASHOUT", "CARD_TXN", "BILL_PAY", "LOGIN"]) if (hasKind(s, k)) out.add(k);
  if (out.size === 0 && /payee|recipient/.test(s)) out.add("TRANSFER");
  return out;
}

function keyOf(s) {
  const m = /\bsame (account|customer|card|device|payee|recipient|beneficiary)\b/.exec(s);
  const w = m ? m[1] : null;
  if (w === "account") return "account";
  if (w === "customer") return "customer";
  if (w === "card") return "card";
  if (w === "device") return "device";
  if (w) return "payee";
  if (/\b(?:this|that|the) (?:payee|recipient)|to (?:this|that|the) (?:payee|recipient|account)|into (?:this|that|the) payee/.test(s)) return "payee";
  if (/\b(?:this|that|the) device\b/.test(s)) return "device";
  if (/\b(?:this|that|the) card\b/.test(s)) return "card";
  if (/\b(?:this|that|the) account\b|from the account|account has|account's/.test(s)) return "account";
  if (/\bcustomer\b|\bthey\b|\bthis person\b/.test(s)) return "customer";
  return null;
}

function aggOf(s) {
  if (/\b(?:different|distinct|unique|separate)\b/.test(s)) return "distinct";
  if (/\b(?:largest|biggest|highest|maximum|max|single largest|greatest)\b/.test(s)) return "max";
  if (/\b(?:total|sum|added up|add up|adds up|combined|altogether|in all)\b/.test(s)) return "sum";
  return "count";
}

function featureTag(s) {
  if (/\bfail|unsuccessful|did not succeed|didn't succeed|wrong password/.test(s)) return "failed";
  if (/succe(?:ss|ed)|successful|logged in/.test(s)) return "success";
  if (/never (?:paid|sent)|not (?:paid|sent) (?:to )?before|new payees?|payees? (?:they|the customer|this customer) (?:have|has) never|first[- ]seen is missing|first time/.test(s)) return "newpayee";
  return null;
}

// Choose the history feature whose meaning fits the clause best.
function matchFeature(s, win, inc) {
  const agg = aggOf(s);
  const kinds = kindSet(s);
  const key = keyOf(s);
  const tag = featureTag(s);
  const small = /\b100\b/.test(s) && kinds.has("CARD_TXN");
  const big = /\b10000\b/.test(s);
  let best = null, bestScore = -Infinity;
  for (const [name, spec] of Object.entries(FEATURE_SPECS)) {
    if (spec.kind !== agg) continue;
    if (win !== null && spec.win !== win) continue;
    if (win === null) continue;
    let score = 0;
    const st = new Set(spec.types);
    const same = st.size === kinds.size && [...st].every((k) => kinds.has(k));
    if (same) score += 6;
    else score -= 2 * [...st].filter((k) => !kinds.has(k)).length + 2 * [...kinds].filter((k) => !st.has(k)).length;
    if (key && spec.key === key) score += 2;
    const want = small ? "small" : big ? "big" : tag;
    if (spec.tag && spec.tag === want) score += 4;
    else if (spec.tag && spec.tag !== want) score -= 5;
    else if (!spec.tag && want && want !== "success") score -= 3;
    if (spec.inc) score += inc ? 2 : -2;
    else if (inc) score -= 2;
    if (score > bestScore) { bestScore = score; best = name; }
  }
  return bestScore > 0 ? best : null;
}

const SEGMENTS = [
  [/\belderly\b/, "ELDERLY"], [/\bstudents?\b/, "STUDENT"], [/\bsalaried\b/, "SALARIED"],
  [/\bbusiness(?:es)?\b/, "BUSINESS"], [/\bexpat(?:riate)?[- ]famil(?:y|ies)\b/, "EXPAT_FAMILY"], [/\bgeneral\b/, "GENERAL"],
];
const RAILS = [[/\bnpsb\b/, "NPSB"], [/\bbeftn\b/, "BEFTN"], [/\brtgs\b/, "RTGS"], [/\binternal\b/, "INTERNAL"]];
const AGE_BANDS = [
  [/18\s*(?:-|to|and)\s*25/, "18-25"], [/26\s*(?:-|to|and)\s*35/, "26-35"], [/36\s*(?:-|to|and)\s*45/, "36-45"],
  [/46\s*(?:-|to|and)\s*59/, "46-59"], [/60\s*(?:\+|or_(?:more|older|over|above)|and (?:over|above|older))/, "60+"],
];
const TYPES = [
  ...["ANALYST_VERDICT", "BENEFICIARY_ADD", "BILL_PAY", "CARD_TXN", "DEVICE_CHANGE", "MFS_CASHOUT", "PASSWORD_RESET",
    "REMITTANCE_IN", "SALARY_CREDIT", "SIM_SWAP"].map((t) => [new RegExp(`\\b${t.toLowerCase()}\\b`), t]),
  [/analyst verdicts?/, "ANALYST_VERDICT"], [/beneficiary adds?|added a beneficiary|beneficiary add/, "BENEFICIARY_ADD"],
  [/bill payments?/, "BILL_PAY"], [/card payments?/, "CARD_TXN"], [/device changes?/, "DEVICE_CHANGE"],
  [/\blogins?\b/, "LOGIN"], [/mfs cash-?outs?|cash-?outs?/, "MFS_CASHOUT"], [/password resets?/, "PASSWORD_RESET"],
  [/incoming remittances?|remittances?/, "REMITTANCE_IN"], [/salary credits?/, "SALARY_CREDIT"],
  [/sim swaps?/, "SIM_SWAP"], [/\btransfers?\b/, "TRANSFER"],
];

// Find the comparison: returns { op, value } given the clause and the fact's value kind.
function readComparison(s, ctx, valueKind) {
  const list = (() => { const m = /¤(\d+)¤/.exec(s); return m ? ctx.lists[Number(m[1])] : null; })();
  if (/missing_or_null|\bis missing\b|\bis null\b|has no value/.test(s)) return { op: "is_missing", value: null };
  if (/contains? any of/.test(s)) {
    if (/empty list/.test(s)) return { op: "contains_any", value: [] };
    return { op: "contains_any", value: list || [] };
  }
  if (/\b(?:is |are )?none of\b|\bnot one of\b|\bis not any of\b/.test(s)) {
    if (/empty list/.test(s) && !list) return { op: "not_in", value: [] };
    return { op: "not_in", value: list || enumList(s, valueKind) };
  }
  if (/\b(?:is |are )?one of\b|\bis any of\b|\bis among\b/.test(s)) {
    if (/empty list/.test(s) && !list) return { op: "in", value: [] };
    return { op: "in", value: list || enumList(s, valueKind) };
  }
  // An explicit "whether ... equals X" states the value outright.
  let ex;
  if ((ex = /\b(does not equal|doesn't equal|is not equal to|not equal to|equals|is equal to)\s+(true|false|the number (-?\d+))\b/.exec(s))) {
    const op = /not|n't/.test(ex[1]) ? "neq" : "eq";
    return { op, value: ex[3] !== undefined ? Number(ex[3]) : ex[2] === "true" };
  }
  const neg = /\bis not equal to\b|\bnot equal to\b|\bis something other than\b|\bdoes not equal\b|\bdoesn't equal\b|\bis not\b|\bisn't\b|\bother than\b/.test(s);
  // Typed literals: "the number 1", "the string "7000"", true / false, null.
  let m;
  if ((m = /the number (-?\d+)/.exec(s))) return { op: neg ? "neq" : "eq", value: Number(m[1]) };
  if (/the string ¤\d+¤/.test(s) && list) return { op: neg ? "neq" : "eq", value: list[0] };
  if (list && list.length === 1 && valueKind !== "number") return { op: neg ? "neq" : "eq", value: list[0] };
  if (valueKind === "number") {
    if ((m = new RegExp(`${NUM}${UNIT}\\s*(?:ago\\s*)?or_(?:more|greater|higher|above|longer|older|over)`).exec(s))) return { op: "gte", value: Number(m[1]) };
    if ((m = new RegExp(`\\bat least\\s*${NUM}`).exec(s))) return { op: "gte", value: Number(m[1]) };
    if ((m = new RegExp(`${NUM}${UNIT}\\s*(?:ago\\s*)?or_(?:less|fewer|lower|below|shorter|under|earlier)`).exec(s))) return { op: "lte", value: Number(m[1]) };
    if ((m = new RegExp(`\\b(?:no more than|at most|not more than)\\s*${NUM}`).exec(s))) return { op: "lte", value: Number(m[1]) };
    if ((m = new RegExp(`\\b(?:more than|greater than|higher than|larger than|bigger than|longer than|exceeds?)\\s*${NUM}`).exec(s))) return { op: "gt", value: Number(m[1]) };
    if ((m = new RegExp(`\\b(?:less than|fewer than|lower than|smaller than|shorter than)\\s*${NUM}`).exec(s))) return { op: "lt", value: Number(m[1]) };
    if ((m = new RegExp(`(?:^|\\D)${NUM}(?!\\d)`).exec(s))) return { op: neg ? "neq" : "eq", value: Number(m[1]) };
    if (/\btrue\b/.test(s)) return { op: neg ? "neq" : "eq", value: true };
    if (/\bfalse\b/.test(s)) return { op: neg ? "neq" : "eq", value: false };
    if (list) return { op: neg ? "neq" : "eq", value: list[0] };
    throw new CompileError(`no number in "${s}"`);
  }
  if (valueKind === "boolean") {
    if (/\btrue\b/.test(s)) return { op: neg && !/\bnot true\b/.test(s) ? "neq" : "eq", value: true };
    if (/\bfalse\b/.test(s)) return { op: neg ? "neq" : "eq", value: false };
    return null; // caller decides from the meaning
  }
  if ((m = /\b(?:true|false)\b/.exec(s))) return { op: neg ? "neq" : "eq", value: m[0] === "true" };
  return null;
}

function enumList(s, valueKind) {
  const tables = { rail: RAILS, segment: SEGMENTS, type: TYPES };
  const t = tables[valueKind];
  if (!t) return [];
  const found = [];
  for (const [re, v] of t) {
    const g = new RegExp(re.source, "g");
    let m;
    while ((m = g.exec(s))) found.push([m.index, v]);
  }
  found.sort((a, b) => a[0] - b[0]);
  return [...new Set(found.map((x) => x[1]))];
}

function enumLeaf(fact, s, ctx, table, valueKind) {
  const cmp = readComparison(s, ctx, valueKind);
  if (cmp && (cmp.op === "in" || cmp.op === "not_in" || cmp.op === "is_missing")) return { fact, ...cmp };
  if (cmp && typeof cmp.value === "string") return { fact, ...cmp };
  for (const [re, v] of table) {
    if (re.test(s)) {
      const neg = /\bnot\b|\bisn't\b|\bother than\b|\baren't\b/.test(s);
      return { fact, op: neg ? "neq" : "eq", value: v };
    }
  }
  if (cmp) return { fact, ...cmp };
  throw new CompileError(`no value for ${fact}`);
}

function boolLeaf(fact, s, ctx, positive) {
  const cmp = readComparison(s, ctx, "boolean");
  if (cmp) return { fact, ...cmp };
  return { fact, op: "eq", value: positive };
}

function numLeaf(fact, s, ctx) {
  return { fact, ...readComparison(s, ctx, "number") };
}

function strLeaf(fact, s, ctx) {
  const cmp = readComparison(s, ctx, "string");
  if (!cmp) throw new CompileError(`no value for ${fact}`);
  return { fact, ...cmp };
}

const BARE_CMP = /^(?:it is |is |and )?(?:at least|at most|no more than|not more than|more than|less than|fewer than|greater than|lower than|higher than|under|over|above|below|-?\d+(?:\s*\w+)? or_\w+)\b/;

function parseLeaf(raw, ctx) {
  // A bare comparison ("... at least 1 and less than 5") reuses the previous leaf's numeric fact.
  if (ctx.lastNum && BARE_CMP.test(raw)) return numLeaf(ctx.lastNum, raw, ctx);
  const leaf = parseLeafInner(raw, ctx);
  const known = typeof leaf?.fact === "string" && !/^(?:undefined|unknown)\./.test(leaf.fact);
  ctx.lastNum = known && typeof leaf.value === "number" ? leaf.fact : null;
  return leaf;
}

function parseLeafInner(raw, ctx) {
  let s = raw;
  // Window "in the N minutes before this one" (both ends included).
  let win = null;
  const wm = /\b(?:in|during|over|within|from)?\s*the (?:last |past |previous |preceding )?(\d+) minutes? (?:before|leading up to|prior to|up to)\b(?: (?:this|the current|the) (?:one|event|payment|transfer|login|transaction|cash-?out))?|\b(?:in|during|over|within) the (?:last|past|previous|preceding) (\d+) minutes?\b|\b(?:in|during|within) (?:the|a) (\d+)-minute window(?: before (?:this|the current) (?:one|event|payment))?/.exec(s);
  if (wm) { win = Number(wm[1] || wm[2] || wm[3]); s = s.replace(wm[0], " "); }
  s = s.replace(/\(?both ends (?:of the window )?included\)?|both ends included|with both ends counted/g, " ");
  const inc = /including (?:this|the current) one|this one included|counting this one|this one (?:also )?counts|including the current|current one (?:also )?counts|this one too|this one as well|including this (?:payment|transfer|event|cash-?out)|this (?:transfer|payment|event|cash-?out|card payment|login) included/.test(s);
  s = s.replace(/\s+/g, " ").trim();

  // --- built-in facts tied to the payee
  if (/beneficiar|saved (?:this|the|that) payee|added (?:this|the|that) payee/.test(s) && /minute/.test(s)) {
    return numLeaf("counterparty.mins_since_beneficiary_add", s, ctx);
  }
  if (/first (?:paid|sent|payment)|first started paying|days? since .*first|(?:been )?paying (?:this|the|that) payee for/.test(s) && /\bdays?\b/.test(s)) {
    return numLeaf("counterparty.first_seen_days", s, ctx);
  }
  if (/confirm/.test(s) && /fraud/.test(s)) {
    return boolLeaf("counterparty.confirmed_fraud", s, ctx, !/\bnot\b|\bnever\b|n't/.test(s.replace(/not the case/, "")));
  }
  if (win === null && /never (?:paid|sent)|not (?:paid|sent)(?: (?:to|money to))? (?:this payee |that payee |them )?before|new payee|payee is new|payee (?:they|the customer|this customer) (?:have|has) never|first time (?:paying|sending)|payee (?:is )?(?:not )?new|already paid|paid before|has paid (?:this|that) payee/.test(s)) {
    const cmp = readComparison(s, ctx, "boolean");
    if (cmp) return { fact: "counterparty.is_new", ...cmp };
    const positive = /never|new\b|first time/.test(s) && !/not new|isn't new/.test(s);
    return { fact: "counterparty.is_new", op: "eq", value: positive };
  }

  // --- minutes since (no window)
  if (win === null && /minutes? (?:ago|since|have passed|passed|had passed)|how many minutes|how long ago|whole minutes|minutes?(?: or_\w+)? before (?:this|the)/.test(s)) {
    if (/sim/.test(s)) return numLeaf("f.mins_since_sim_swap", s, ctx);
    if (/password|reset/.test(s)) return numLeaf("f.mins_since_reset", s, ctx);
    if (/device/.test(s) && /chang|moved|switch|new device/.test(s)) return numLeaf("f.mins_since_device_change", s, ctx);
    if (/outgoing|payment|transfer|cash-?out|bill/.test(s)) return numLeaf("f.mins_since_out", s, ctx);
    if (/log/.test(s)) {
      if (/fail|unsuccessful/.test(s)) return numLeaf("f.mins_since_fail", s, ctx);
      return numLeaf("f.mins_since_login", s, ctx);
    }
  }

  // --- latest value of an earlier event
  if (/memo/.test(s) && /\b(?:last|latest|most recent|previous|earlier|prior)\b/.test(s)) {
    if (hasKind(s, "MFS_CASHOUT") || /outgoing/.test(s)) return strLeafOrList("f.last_out_memo", s, ctx);
    return strLeafOrList("f.last_memo", s, ctx);
  }
  if (/method|done (?:by|via|through|over)|reset (?:by|via|through|over)|reset was done/.test(s) && /password|reset/.test(s) && /\b(?:last|latest|most recent(?:ly)?|previous|earlier)\b/.test(s) && !/minute/.test(s)) {
    return strLeafOrList("f.last_reset_method", s, ctx);
  }
  if (/device/.test(s) && /chang|moved|switch/.test(s) && /\b(?:last|latest|most recent(?:ly)?|previous)\b/.test(s) && !/minute/.test(s)) {
    return strLeafOrList("f.new_device", s, ctx);
  }

  // --- windowed history features
  if (win !== null) {
    const name = matchFeature(s, win, inc);
    if (!name) return { fact: "unknown.feature", op: "eq", value: null };
    let rest = s;
    if (FEATURE_SPECS[name].tag === "small") rest = rest.replace(/(?:of |for |worth |with an amount of )?(?:at most |no more than )?100(?: taka)?(?: or_less)?(?: each)?/, " ");
    if (FEATURE_SPECS[name].tag === "big") rest = rest.replace(/(?:of |for |worth |with an amount of )?(?:at least )?10000(?: taka)?(?: or_more)?(?: each)?/, " ");
    return numLeaf(name, rest, ctx);
  }

  // --- built-ins about this payment
  if (/percent|%|per cent/.test(s)) return numLeaf("txn.amount_pct_of_monthly_avg", s, ctx);
  if (/\bhour\b|o'clock|clock/.test(s)) return numLeaf("txn.hour", s, ctx);
  if (/balance|could still spend|can still spend|available to spend|available funds/.test(s)) return numLeaf("account.balance", s, ctx);
  if (/\bhome\b|usual (?:city|district|place|location)/.test(s) && !/¤/.test(s) && /made|where|from|in|geo|city|district|location|place/.test(s)) {
    const neg = /\bnot\b|n't|\baway\b|outside|other than|elsewhere/.test(s);
    const cmp = readComparison(s, ctx, "boolean");
    if (cmp) return { fact: "txn.geo_is_home", ...cmp };
    return { fact: "txn.geo_is_home", op: "eq", value: !neg };
  }

  // --- event fields
  if (/average monthly|monthly average|avg monthly/.test(s)) return numLeaf("event.customer.avg_monthly_out", s, ctx);
  if (/account (?:was )?opened|account age|account is \d+ days old|days old|opened .* days ago|account has existed|age of the account/.test(s)) return numLeaf("event.customer.account_age_days", s, ctx);
  if (/last active|inactive|last activity|since .* last (?:active|used)|dormant|days since .* active/.test(s)) return numLeaf("event.customer.last_active_days", s, ctx);
  if (/\baged?\b|age band|years old/.test(s)) return enumLeaf("event.customer.age_band", s, ctx, AGE_BANDS, "age");
  if (/\bsegment\b/.test(s) || (/customers?\b/.test(s) && SEGMENTS.some(([re]) => re.test(s)))) return enumLeaf("event.customer.segment", s, ctx, SEGMENTS, "segment");
  if (/\brail\b|\bsent (?:by|over|via|through)\b|npsb|beftn|rtgs|internal/.test(s)) return enumLeaf("event.rail", s, ctx, RAILS, "rail");
  if (/\bmemo\b|note|message|reference text/.test(s)) return strLeafOrList("event.memo", s, ctx);
  if (/merchant/.test(s)) {
    if (/countr|based in|located in|abroad|foreign/.test(s)) return strLeafOrList("event.merchant.country", s, ctx);
    if (/sells|categor|kind of (?:merchant|shop|business)|type of merchant/.test(s)) return strLeafOrList("event.merchant.category", s, ctx);
    return strLeafOrList("event.merchant.id", s, ctx);
  }
  if (/online|point of sale|\bpos\b|in person|entry mode|card was (?:used|present)/.test(s)) {
    return enumLeaf("event.entry_mode", s, ctx, [[/online/, "ONLINE"], [/point of sale|\bpos\b|in person/, "POS"]], "entry");
  }
  if (/biller|kind of bill|bill categor|bill is for|bill for/.test(s)) return strLeafOrList("event.biller_category", s, ctx);
  if (/source country|remittance .* from|sent from abroad|came from/.test(s)) return strLeafOrList("event.source_country", s, ctx);
  if (/salary .* (?:paid by|from)|who paid the salary|salary source|employer/.test(s)) return strLeafOrList("event.source", s, ctx);
  if (/\bagent\b/.test(s)) return strLeafOrList("event.agent_id", s, ctx);
  if (/\bcard\b/.test(s) && /¤/.test(s)) return strLeafOrList("event.card_id", s, ctx);
  if (/payee|recipient|counterparty|beneficiary/.test(s)) {
    if (/\bbank\b/.test(s)) return strLeafOrList(/beneficiary/.test(s) && !/payee/.test(s) ? "event.beneficiary.bank" : "event.counterparty.bank", s, ctx);
    if (/\bname/.test(s)) return strLeafOrList(/beneficiary/.test(s) && !/payee/.test(s) ? "event.beneficiary.name" : "event.counterparty.name", s, ctx);
    if (/first.seen|first paid date/.test(s)) return strLeafOrList("event.counterparty.first_seen", s, ctx);
    return strLeafOrList("event.counterparty.account_id", s, ctx);
  }
  if (/old device/.test(s)) return strLeafOrList("event.old_device_id", s, ctx);
  if (/new device/.test(s)) return strLeafOrList("event.new_device_id", s, ctx);
  if (/\bdevice\b/.test(s)) return strLeafOrList("event.device_id", s, ctx);
  if (/usual (?:city|district|place)|home (?:city|district|geo)/.test(s)) return strLeafOrList("event.customer.home_geo", s, ctx);
  if (/\bcity\b|district|where (?:this|the|it)|made (?:from|in)|\bgeo\b|location|place|(?:happened|took place|was made|occurred) (?:in|at|from)|\b(?:in|from) ¤/.test(s)) return strLeafOrList("event.geo", s, ctx);
  if (/customer(?:'s)? id|customer identifier/.test(s)) return strLeafOrList("event.customer.id", s, ctx);
  if (/account id|account number|from account/.test(s) && /¤/.test(s)) return strLeafOrList("event.account_id", s, ctx);
  if (/reset method|method/.test(s)) return strLeafOrList("event.method", s, ctx);
  if (/login (?:succeeded|worked|was successful|failed)|success/.test(s)) {
    const cmp = readComparison(s, ctx, "boolean");
    if (cmp) return { fact: "event.success", ...cmp };
    return { fact: "event.success", op: "eq", value: !/fail|not|n't/.test(s) };
  }
  if (/verdict/.test(s)) return enumLeaf("event.verdict", s, ctx, [[/fraud/, "FRAUD"], [/legit/, "LEGIT"]], "verdict");
  if (/\bref(?:erence)? seq|refers to/.test(s)) return numLeaf("event.ref_seq", s, ctx);
  if (/event (?:type|is an?)|type of (?:the )?event|it's an?|it is an?|this is an?/.test(s) && TYPES.some(([re]) => re.test(s))) {
    return enumLeaf("event.type", s, ctx, TYPES, "type");
  }
  if (/amount|taka|\btk\b|sum of money|how much/.test(s)) return numLeaf("event.amount", s, ctx);
  // Something the keyword table does not define (a risk score, an unknown window, ...): a missing fact.
  return undefinedLeaf(s, ctx);
}

function strLeafOrList(fact, s, ctx) {
  const cmp = readComparison(s, ctx, "string");
  if (!cmp) throw new CompileError(`no value for ${fact}`);
  return { fact, ...cmp };
}

function undefinedLeaf(s, ctx) {
  let cmp = null;
  try { cmp = readComparison(s, ctx, "number"); } catch { cmp = null; }
  return { fact: "undefined.fact", ...(cmp || { op: "eq", value: null }) };
}

// ---------------------------------------------------------------- public API

const cache = new Map();

// Compile one rule text into { when, then, stop }.
export function compileText(text) {
  if (cache.has(text)) return cache.get(text);
  const { s, lists } = normalise(text);
  const { then, stop, cond } = readOutcome(s);
  let c = cond.replace(/\.\s+/g, ", ");
  for (const re of AND_JOINERS) c = c.replace(re, ", and ");
  const when = parseCond(c, { lists });
  const out = { when, then, stop };
  cache.set(text, out);
  return out;
}
