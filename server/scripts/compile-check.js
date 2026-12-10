// Compiles every case in test/compilerCases.js with the real LLM and compares with the expected rule.
// all/any children are compared ignoring order; every "undefined.*" fact counts as the same.
// Usage: node scripts/compile-check.js
const cases = require('../test/compilerCases');
const { compileTexts } = require('../src/services/ruleCompiler');

const BATCH = 6; // about the size of one ruleset

const canonical = (node) => {
  if (!node || typeof node !== 'object') return JSON.stringify(node);
  for (const key of ['all', 'any']) {
    if (Array.isArray(node[key])) return `${key}(${node[key].map(canonical).sort().join(',')})`;
  }
  if ('not' in node) return `not(${canonical(node.not)})`;
  const fact = String(node.fact).startsWith('undefined.') ? 'undefined.*' : node.fact;
  return `${fact} ${node.op} ${JSON.stringify(node.value)}`;
};

const describe = (rule) => `${canonical(rule.when)} => ${JSON.stringify(rule.then)} stop=${rule.stop}`;

(async () => {
  const results = [];
  for (let from = 0; from < cases.length; from += BATCH) {
    const chunk = cases.slice(from, from + BATCH);
    const started = Date.now();
    const bodies = await compileTexts(chunk.map((c) => c.text), Date.now() + 6500);
    const ms = Date.now() - started;
    bodies.forEach((got, k) => {
      const i = from + k;
      results.push(got
        ? { i, ms, ok: describe(got) === describe(cases[i].expect), got: describe(got) }
        : { i, ms, ok: false, got: 'NOT COMPILED' });
    });
  }

  for (const r of results) {
    if (r.ok) {
      console.log(`ok   #${r.i} (${r.ms} ms)`);
    } else {
      console.log(`FAIL #${r.i} (${r.ms} ms)\n  text: ${cases[r.i].text}\n  want: ${describe(cases[r.i].expect)}\n  got:  ${r.got}`);
    }
  }
  const passed = results.filter((r) => r.ok).length;
  console.log(`\n${passed}/${results.length} compiled exactly`);
  process.exit(passed === results.length ? 0 : 1);
})();
