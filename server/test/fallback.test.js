// When Gemini cannot compile a rule, the hand-written parser compiles it instead of dropping it.
const test = require('node:test');
const assert = require('node:assert/strict');
const config = require('../src/config');
const { compileRuleset } = require('../src/services/ruleCompiler');
const { compileByHand } = require('../src/services/compiler/handFallback');

const ruleset = (rules) => ({
  version: 'T',
  default: { decision: 'APPROVE', reason: 'NONE' },
  rules: rules.map((text, i) => ({ id: `R-${i + 1}`, priority: i + 1, enabled: true, text })),
});

test('rules still compile when no Gemini model is available', async () => {
  const saved = config.geminiModels;
  config.geminiModels = []; // every Gemini attempt is skipped, as when quota is gone
  try {
    const compiled = await compileRuleset(ruleset([
      'If the amount is more than 20000 and the payee\'s account is none of these: "X-1", "X-2", then hold it for the analysts as mule activity, and keep checking the rest.',
      'If the same card was already used for 3 or more card payments in the 5 minutes before this one, and the merchant\'s country is something other than "BD", decline it as card testing, freeze the account, and don\'t check any further rules.',
    ]));
    assert.equal(compiled.rules.length, 2);
    assert.deepEqual(compiled.rules[0].when, {
      all: [
        { fact: 'event.amount', op: 'gt', value: 20000 },
        { fact: 'event.counterparty.account_id', op: 'not_in', value: ['X-1', 'X-2'] },
      ],
    });
    assert.deepEqual(compiled.rules[0].then, { decision: 'HOLD', reason: 'MULE_ACTIVITY', freeze: false });
    assert.equal(compiled.rules[0].stop, false);
    assert.deepEqual(compiled.rules[1].then, { decision: 'DECLINE', reason: 'CARD_TESTING', freeze: true });
    assert.equal(compiled.rules[1].stop, true);
  } finally {
    config.geminiModels = saved;
  }
});

test('facts outside the keyword table read as undefined.*', async () => {
  const compiled = await compileByHand(
    'If it was sent by RTGS and the customer\'s risk score is at least 80, decline it as an account takeover and keep checking the rest.',
  );
  const facts = compiled.when.all.map((leaf) => leaf.fact);
  assert.equal(facts[0], 'event.rail');
  assert.ok(facts[1].startsWith('undefined.'), facts[1]);
});

test('unreadable text throws, so the caller drops the rule', async () => {
  await assert.rejects(compileByHand('blah blah'));
});
