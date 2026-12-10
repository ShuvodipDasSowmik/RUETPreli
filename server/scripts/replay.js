// Replays night files against a running service and diffs every graded field.
// Usage: node scripts/replay.js [baseUrl] [night.json ...]
//   defaults: http://localhost:3000, every file in test/nights/
// File format = Night_Watch_Night_0.json. Deliveries of an "ooo" wave block are sent together,
// in the wave's order, a few ms apart; session ids get a run suffix so reruns don't collide.
const fs = require('fs');
const path = require('path');

const args = process.argv.slice(2);
const baseUrl = (args[0] && args[0].startsWith('http') ? args.shift() : 'http://localhost:3000').replace(/\/$/, '');
const nightsDir = path.join(__dirname, '..', 'test', 'nights');
const files = args.length ? args : fs.readdirSync(nightsDir).filter((f) => f.endsWith('.json')).map((f) => path.join(nightsDir, f));
const runId = Date.now().toString(36);

const GRADED = ['decision', 'reason_codes', 'matched_rules', 'actions', 'balance_after', 'error'];
const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

const post = async (event) => {
  const started = Date.now();
  const response = await fetch(`${baseUrl}/decide`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: typeof event === 'string' ? event : JSON.stringify(event),
  });
  const text = await response.text();
  let body;
  try { body = JSON.parse(text); } catch { body = text; }
  return { status: response.status, body, ms: Date.now() - started };
};

const diff = (expected, actual) => {
  const problems = [];
  if (expected.status !== actual.status) problems.push(`status ${actual.status} != ${expected.status}`);
  const exp = expected.body || {};
  const act = actual.body || {};
  for (const field of GRADED) {
    if (field in exp && !same(exp[field], act[field])) {
      problems.push(`${field}: got ${JSON.stringify(act[field])}, want ${JSON.stringify(exp[field])}`);
    }
  }
  for (const [name, value] of Object.entries(exp.facts || {})) {
    if (!same(value, act.facts?.[name])) {
      problems.push(`facts.${name}: got ${JSON.stringify(act.facts?.[name])}, want ${JSON.stringify(value)}`);
    }
  }
  return problems;
};

const withRunSuffix = (delivery) => {
  if (typeof delivery.event === 'string' || !delivery.event?.session_id) return delivery.event;
  return { ...delivery.event, session_id: `${delivery.event.session_id}-${runId}` };
};

const replayNight = async (file) => {
  const night = JSON.parse(fs.readFileSync(file, 'utf8'));
  const deliveries = night.deliveries;
  let checks = 0;
  let failures = 0;
  let slowest = 0;

  const report = (delivery, actual) => {
    checks += 1;
    slowest = Math.max(slowest, actual.ms);
    const problems = diff(delivery, actual);
    const label = `${delivery.event?.type || 'raw'} seq=${delivery.event?.seq ?? '?'}`;
    if (problems.length) {
      failures += 1;
      console.log(`  FAIL ${label}\n       ${problems.join('\n       ')}`);
    } else if (process.env.VERBOSE) {
      console.log(`  ok   ${label} (${actual.ms} ms)`);
    }
  };

  for (let i = 0; i < deliveries.length;) {
    const delivery = deliveries[i];
    if (delivery.wave === 'ooo' || delivery.wave === 'rush') {
      const block = deliveries.filter((d, j) => j >= i && d.wave === delivery.wave && d.block === delivery.block);
      const wave = (night.waves || [])[delivery.block];
      const order = wave?.order || block.map((d) => d.event.seq);
      const ordered = order.map((seq) => block.find((d) => d.event.seq === seq)).filter(Boolean);
      const results = await Promise.all(ordered.map((d, k) => new Promise((resolve) => {
        setTimeout(() => post(withRunSuffix(d)).then((r) => resolve([d, r])), k * 30);
      })));
      results.forEach(([d, r]) => report(d, r));
      i += block.length;
    } else {
      if (delivery.delay_ms) await new Promise((r) => setTimeout(r, delivery.delay_ms));
      report(delivery, await post(withRunSuffix(delivery)));
      i += 1;
    }
  }
  console.log(`${failures ? 'FAIL' : 'PASS'} ${path.basename(file)}: ${checks - failures}/${checks} deliveries correct, slowest ${slowest} ms`);
  return failures;
};

(async () => {
  let failed = 0;
  for (const file of files) failed += await replayNight(file);
  process.exit(failed ? 1 : 0);
})();
