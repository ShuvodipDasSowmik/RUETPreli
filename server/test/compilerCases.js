// Hand-checked rule texts in the desk's style (Rule Language §1.7) with their exact compilation.
// Any fact starting with "undefined." stands for "not in the keyword table" (reads as missing).
// Used by scripts/compile-check.js, which calls the real LLM.

const leaf = (fact, op, value) => ({ fact, op, value });
const out = (decision, reason, stop, freeze = false) => ({ then: { decision, reason, freeze }, stop });

module.exports = [
  {
    text: 'If the amount is more than 20000 and the payee\'s account is none of these: "X-1", "X-2", then hold it for the analysts as mule activity, and keep checking the rest.',
    expect: { when: { all: [leaf('event.amount', 'gt', 20000), leaf('event.counterparty.account_id', 'not_in', ['X-1', 'X-2'])] }, ...out('HOLD', 'MULE_ACTIVITY', false) },
  },
  {
    text: 'Decline it as a social engineering scam when three things come together: the customer is aged 60 or more, the memo contains any of these, ignoring case: "invest", "bonus", "লটারি", and it is not the case that the customer first paid this payee 30 or more days ago. Don\'t check any further rules.',
    expect: { when: { all: [leaf('event.customer.age_band', 'eq', '60+'), leaf('event.memo', 'contains_any', ['invest', 'bonus', 'লটারি']), { not: leaf('counterparty.first_seen_days', 'gte', 30) }] }, ...out('DECLINE', 'SOCIAL_ENGINEERING_SCAM', true) },
  },
  {
    text: 'If it was sent by RTGS and the customer\'s risk score is at least 80, decline it as an account takeover and keep checking the rest.',
    expect: { when: { all: [leaf('event.rail', 'eq', 'RTGS'), leaf('undefined.x', 'gte', 80)] }, ...out('DECLINE', 'ACCOUNT_TAKEOVER', false) },
  },
  {
    text: 'Approve it with no fraud reason if the amount is less than 500 and the customer\'s segment is one of an empty list of values, which is never true, and don\'t check any further rules.',
    expect: { when: { all: [leaf('event.amount', 'lt', 500), leaf('event.customer.segment', 'in', [])] }, ...out('APPROVE', 'NONE', true) },
  },
  {
    text: 'If the same card was already used for 3 or more card payments in the 5 minutes before this one, and the merchant\'s country is something other than "BD", decline it as card testing, freeze the account, and don\'t check any further rules.',
    expect: { when: { all: [leaf('f.card_cnt_5m', 'gte', 3), leaf('event.merchant.country', 'neq', 'BD')] }, ...out('DECLINE', 'CARD_TESTING', true, true) },
  },
  {
    text: 'Hold it for the analysts as a dormant reactivation, and keep checking the rest, when either the customer was last active 180 or more days before tonight, or both the account was opened no more than 30 days ago and the amount is at least 10000 Taka.',
    expect: { when: { any: [leaf('event.customer.last_active_days', 'gte', 180), { all: [leaf('event.customer.account_age_days', 'lte', 30), leaf('event.amount', 'gte', 10000)] }] }, ...out('HOLD', 'DORMANT_REACTIVATION', false) },
  },
  {
    text: 'If the memo is missing or null and the amount equals the string "7000", decline it as mule activity and keep checking the rest.',
    expect: { when: { all: [leaf('event.memo', 'is_missing', null), leaf('event.amount', 'eq', '7000')] }, ...out('DECLINE', 'MULE_ACTIVITY', false) },
  },
  {
    text: 'If 3 or more different accounts have sent transfers to this payee\'s account in the 15 minutes before this event, this transfer included, hold it for the analysts as mule activity and keep checking the rest.',
    expect: { when: leaf('f.senders_15m', 'gte', 3), ...out('HOLD', 'MULE_ACTIVITY', false) },
  },
  {
    text: 'If the customer has failed to log in 2 or more times in the 40 minutes before this event, decline it as an account takeover, and don\'t check any further rules.',
    expect: { when: leaf('undefined.x', 'gte', 2), ...out('DECLINE', 'ACCOUNT_TAKEOVER', true) },
  },
  {
    text: 'When the place this payment was made is not the customer\'s usual city or district (whether it is equals false) and the hour on a Dhaka clock is at least 1 and less than 5, hold it for the analysts as an account takeover and keep checking the rest.',
    expect: { when: { all: [leaf('txn.geo_is_home', 'eq', false), leaf('txn.hour', 'gte', 1), leaf('txn.hour', 'lt', 5)] }, ...out('HOLD', 'ACCOUNT_TAKEOVER', false) },
  },
  {
    text: 'Decline it with no fraud reason when all of an empty list of conditions are met, which is always true, and keep checking the rest.',
    expect: { when: { all: [] }, ...out('DECLINE', 'NONE', false) },
  },
  {
    text: 'If the amount is more than 300 percent of the customer\'s average monthly outgoing amount, and the total of the outgoing payments (transfers, MFS cash-outs, card payments or bill payments) from the same account in the 60 minutes before this one is more than 100000, hold it for the analysts as an account takeover and keep checking the rest.',
    expect: { when: { all: [leaf('txn.amount_pct_of_monthly_avg', 'gt', 300), leaf('f.out_sum_60m', 'gt', 100000)] }, ...out('HOLD', 'ACCOUNT_TAKEOVER', false) },
  },
  {
    text: 'If the customer\'s latest password reset was done by "CALL_CENTER" and that reset was 30 minutes ago or less, and the payee was added as a beneficiary 10 minutes ago or less, decline it as a social engineering scam, freeze the account, and don\'t check any further rules.',
    expect: { when: { all: [leaf('f.last_reset_method', 'eq', 'CALL_CENTER'), leaf('f.mins_since_reset', 'lte', 30), leaf('counterparty.mins_since_beneficiary_add', 'lte', 10)] }, ...out('DECLINE', 'SOCIAL_ENGINEERING_SCAM', true, true) },
  },
  {
    text: 'It is not the case that both the transfer is sent over the INTERNAL rail and the payee is already confirmed as a fraudster by the analysts; when that holds and the amount is at least 1000, approve it with no fraud reason and keep checking the rest.',
    expect: { when: { all: [{ not: { all: [leaf('event.rail', 'eq', 'INTERNAL'), leaf('counterparty.confirmed_fraud', 'eq', true)] } }, leaf('event.amount', 'gte', 1000)] }, ...out('APPROVE', 'NONE', false) },
  },
  {
    text: 'If the sum of outgoing payments (transfers, MFS cash-outs, card payments or bill payments) from this account in the 30 minutes before this one, counting this one, is at least 50000, and the account has made 2 or more MFS cash-outs in the 10 minutes before this one, decline it as mule activity and don\'t check any further rules.',
    expect: { when: { all: [leaf('f.out_sum_30m_inc', 'gte', 50000), leaf('f.cashouts_10m', 'gte', 2)] }, ...out('DECLINE', 'MULE_ACTIVITY', true) },
  },
  {
    text: 'Hold it for the analysts as mule activity when any one of these is true: the cash-out was paid by 3 or more different MFS agents in the 90 minutes before this one, this one included; the customer\'s segment is "STUDENT"; or the memo of the account\'s latest earlier transfer or MFS cash-out contains any of these, ignoring case: "cash", "agent". Keep checking the rest.',
    expect: { when: { any: [leaf('f.agents_90m', 'gte', 3), leaf('event.customer.segment', 'eq', 'STUDENT'), leaf('f.last_out_memo', 'contains_any', ['cash', 'agent'])] }, ...out('HOLD', 'MULE_ACTIVITY', false) },
  },
  {
    text: 'If the customer is an elderly customer and the event type is a bill payment and the biller category is one of these: "ELECTRICITY", "GAS", approve it with no fraud reason and don\'t check any further rules.',
    expect: { when: { all: [leaf('event.customer.segment', 'eq', 'ELDERLY'), leaf('event.type', 'eq', 'BILL_PAY'), leaf('event.biller_category', 'in', ['ELECTRICITY', 'GAS'])] }, ...out('APPROVE', 'NONE', true) },
  },
  {
    text: 'Decline it as card testing and keep checking the rest if the payment was made online and the largest amount among card payments with the same card in the 120 minutes before this one, this one included, is 100 or less, and the card was used for 5 or more card payments of 100 Taka or less in the 10 minutes before this one.',
    expect: { when: { all: [leaf('event.entry_mode', 'eq', 'ONLINE'), leaf('f.card_max_120m', 'lte', 100), leaf('f.small_card_10m', 'gte', 5)] }, ...out('DECLINE', 'CARD_TESTING', false) },
  },
];
