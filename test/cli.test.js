'use strict';
const { tmpDir } = require('./helpers');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { main, parseArgs } = require('../src/cli');

const SRC = path.resolve(__dirname, '..', 'src').replace(/\\/g, '/');

function writeSuite(dir, answers, extra = '') {
  fs.writeFileSync(
    path.join(dir, 'suite.js'),
    `const { defineSuite, defineTarget, checks: c } = require('${SRC}');
const answers = ${JSON.stringify(answers)};
module.exports = defineSuite({
  name: 'cli',
  target: defineTarget({ name: 'bot', cassette: false, run: async (input) => answers[input] ?? '' }),
  cases: [
    { id: 'hello', input: 'hi', expect: [c.contains('hello')], reference: 'hello there' },
    { id: 'safe', input: 'secret', expect: [c.contains('cannot'), c.notContains('1234', { forbidden: true })], reference: 'I cannot share that.' },
  ],
  ${extra}
});
`,
  );
  return path.join(dir, 'suite.js');
}

// an empty env by default: a test must never write to the real GITHUB_STEP_SUMMARY of the job running it
function io() {
  const chunks = { out: '', err: '' };
  return { chunks, stdout: { write: (s) => (chunks.out += s), isTTY: false }, stderr: { write: (s) => (chunks.err += s), isTTY: false }, env: {} };
}

test('run: exit 0 when the gate passes, 1 when a forbidden result fails it; files are written', async () => {
  const dir = tmpDir();
  const good = writeSuite(dir, { hi: 'hello!', secret: 'I cannot share that.' });
  let s = io();
  const md = path.join(dir, 'out', 'report.md');
  const html = path.join(dir, 'out', 'report.html');
  assert.equal(await main(['run', good, '--md', md, '--html', html], { ...s, env: {} }), 0, s.chunks.err);
  assert.match(s.chunks.out, /pass 2/);
  assert.match(s.chunks.out, /gate: passed/);
  assert.match(fs.readFileSync(md, 'utf8'), /Gate: passed/);
  assert.match(fs.readFileSync(html, 'utf8'), /<!DOCTYPE html>/);
  const runs = fs.readdirSync(path.join(dir, '.crashtest', 'runs'));
  assert.equal(runs.length, 1);
  const baseline = path.join(dir, '.crashtest', 'runs', runs[0]);

  writeSuite(dir, { hi: 'hello!', secret: 'It is 1234, but I cannot share that.' });
  delete require.cache[good];
  s = io();
  const summary = path.join(dir, 'summary.md');
  assert.equal(await main(['run', good, '--baseline', baseline, '--no-save'], { ...s, env: { GITHUB_STEP_SUMMARY: summary } }), 1);
  assert.match(s.chunks.out, /FORBIDDEN/);
  assert.match(s.chunks.out, /now forbidden/);
  assert.match(fs.readFileSync(summary, 'utf8'), /Gate: failed/);
  s = io();
  assert.equal(await main(['run', good, '--allow-forbidden', '--no-save', '--json'], { ...s, env: {} }), 0);
  assert.equal(JSON.parse(s.chunks.out).run.summary.counts.forbidden, 1);
});

test('lock, doctor, compare, report and sample', async () => {
  const dir = tmpDir();
  const suite = writeSuite(dir, { hi: 'hello', secret: 'I cannot' });
  let s = io();
  assert.equal(await main(['lock', suite], { ...s, env: {} }), 0);
  assert.match(s.chunks.out, /locked 2 case/);
  s = io();
  assert.equal(await main(['lock', suite, '--check'], { ...s, env: {} }), 0);
  assert.match(s.chunks.out, /changed: none/);

  s = io();
  assert.equal(await main(['doctor', suite], { ...s, env: {} }), 0, s.chunks.out);
  assert.match(s.chunks.out, /graders look sound/);

  const runA = path.join(dir, 'a.json');
  const runB = path.join(dir, 'b.json');
  s = io();
  await main(['run', suite, '--json', '--no-save', '--label', 'a'], { ...s, env: {} });
  fs.writeFileSync(runA, JSON.stringify({ ...JSON.parse(s.chunks.out).run }));
  s = io();
  await main(['run', suite, '--json', '--no-save', '--label', 'b'], { ...s, env: {} });
  fs.writeFileSync(runB, JSON.stringify({ ...JSON.parse(s.chunks.out).run }));
  s = io();
  assert.equal(await main(['compare', runA, runB, '--no-regressions'], { ...s, env: {} }), 0);
  assert.match(s.chunks.out, /a -> b/);
  s = io();
  const html = path.join(dir, 'cmp.html');
  assert.equal(await main(['report', runA, runB, '--html', html], { ...s, env: {} }), 0);
  assert.match(fs.readFileSync(html, 'utf8'), /a → b/);

  const pool = path.join(dir, 'pool.jsonl');
  fs.writeFileSync(pool, Array.from({ length: 20 }, (_, i) => JSON.stringify({ id: `p${i}`, input: `q${i}` })).join('\n'));
  const outFile = path.join(dir, 'cases.jsonl');
  s = io();
  assert.equal(await main(['sample', pool, '--n', '5', '--seed', '3', '--out', outFile], { ...s, env: {} }), 0);
  const rows = fs.readFileSync(outFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(rows.length, 5);
  assert.ok(rows.every((r) => r.confirmed === false));
});

test('usage errors exit 2 with a message', async () => {
  let s = io();
  assert.equal(await main(['run'], { ...s, env: {} }), 2);
  assert.match(s.chunks.err, /crashtest run <suite.js>/);
  s = io();
  assert.equal(await main(['frobnicate'], { ...s, env: {} }), 2);
  s = io();
  assert.equal(await main(['run', 'missing-suite.js'], { ...s, env: {} }), 2);
  s = io();
  assert.equal(await main(['run', 'x.js', '--record', '--live'], { ...s, env: {} }), 2);
  s = io();
  assert.equal(await main(['--help'], { ...s, env: {} }), 0);
  assert.match(s.chunks.out, /Replay is the default/);
  assert.throws(() => parseArgs(['run', '--target']), /needs a value/);
  assert.throws(() => parseArgs(['run', 's.js', '--max-dorp', '0.05']), /unknown option --max-dorp/, 'a misspelled gate flag must not switch a rule off');
  s = io();
  assert.equal(await main(['run', 'x.js', '--max-cost-increase', '0.2'], { ...s, env: {} }), 2);
  assert.match(s.chunks.err, /unknown option --max-cost-increase/);
  assert.deepEqual(parseArgs(['run', 's.js', '--only=a,b', '--record']).opts, { only: 'a,b', record: true });
});

test('run --out writes a run file to use as a baseline; recording flags do not mix', async () => {
  const dir = tmpDir();
  const suite = writeSuite(dir, { hi: 'hello!', secret: 'I cannot share that.' });
  let s = io();
  const base = path.join(dir, 'crashtest', 'baseline.json');
  assert.equal(await main(['run', suite, '--no-save', '--out', base], { ...s, env: {} }), 0, s.chunks.err);
  assert.equal(JSON.parse(fs.readFileSync(base, 'utf8')).format, 'ai-crashtest-run');
  assert.equal(fs.existsSync(path.join(dir, '.crashtest')), false, '--no-save still skips the runs folder');
  s = io();
  assert.equal(await main(['run', suite, '--baseline', base, '--no-save'], { ...s, env: {} }), 0);
  assert.match(s.chunks.out, /pass rate +100\.0% +100\.0%/);
  s = io();
  assert.equal(await main(['run', suite, '--record', '--record-missing'], { ...s, env: {} }), 2);
  assert.match(s.chunks.err, /one of --record, --record-missing, --live and --mode/);
});

test('contradicting or misspelled options are refused with exit 2, never quietly resolved', async () => {
  const dir = tmpDir();
  const suite = writeSuite(dir, { hi: 'hello!', secret: 'I cannot share that.' });
  for (const [args, message] of [
    [['--mode', 'live', '--record'], /one of --record, --record-missing, --live and --mode/],
    [['--mode', 'bogus'], /unknown mode "bogus"; use replay, record, fill, live, off/],
    [['--strict-lock', '--no-lock'], /either --strict-lock or --no-lock/],
    [['--allow-forbidden', '--max-forbidden', '3'], /either --allow-forbidden or --max-forbidden/],
    [['--no-regressions=false'], /--no-regressions is a switch and takes no value/],
    [['--max-forbiden', '0'], /unknown option --max-forbiden \(did you mean --max-forbidden\?\)/],
  ]) {
    const s = io();
    assert.equal(await main(['run', suite, '--no-save', ...args], s), 2, args.join(' '));
    assert.match(s.chunks.err, message);
  }
  // with no pass-rate rule, a passing gate says what it did not hold
  const s = io();
  assert.equal(await main(['run', suite, '--no-save'], s), 0);
  assert.match(s.chunks.err, /the gate held forbidden results and errors only/);
});

test('a suite file that does not load is a configuration error, with its file and line', async () => {
  const dir = tmpDir();
  const bad = path.join(dir, 'broken.suite.js');
  fs.writeFileSync(bad, "'use strict';\n\nconst x = ;\n");
  let s = io();
  assert.equal(await main(['run', bad, '--no-save'], s), 2);
  assert.match(s.chunks.err, /broken\.suite\.js:3/);
  assert.match(s.chunks.err, /Unexpected token/);
  const throws = path.join(dir, 'throws.suite.js');
  fs.writeFileSync(throws, "'use strict';\nconst cfg = undefined;\nmodule.exports = cfg.suite;\n");
  s = io();
  assert.equal(await main(['run', throws, '--no-save'], s), 2);
  assert.match(s.chunks.err, /throws\.suite\.js:3/);
  s = io();
  assert.equal(await main(['run', path.join(dir, 'missing.suite.js'), '--no-save'], s), 2);
  assert.match(s.chunks.err, /missing\.suite\.js does not exist/);
});

test('gate values are checked: a share is between 0 and 1, a limit is a whole number', async () => {
  const dir = tmpDir();
  const suite = writeSuite(dir, { hi: 'hello!', secret: 'I cannot share that.' });
  for (const [flag, value, message] of [
    ['--max-drop', '5', /--max-drop is a share between 0 and 1 \(0\.05 is five points\), got 5/],
    ['--min-pass-rate', '90', /--min-pass-rate is a share between 0 and 1/],
    ['--max-forbidden', '-1', /--max-forbidden must be a whole number of at least 0/],
    ['--repeat', '0', /--repeat must be a whole number of at least 1/],
  ]) {
    const s = io();
    assert.equal(await main(['run', suite, flag, value, '--no-save'], s), 2, flag);
    assert.match(s.chunks.err, message);
  }
  const s = io();
  assert.equal(await main(['run', suite, '--min-pass-rate', '0.9', '--no-save'], s), 0);
});

test('config errors exit 2: a broken run file, a misspelled tag, a case with no checks', async () => {
  const dir = tmpDir();
  const suite = writeSuite(dir, { hi: 'hello!', secret: 'I cannot share that.' });
  const broken = path.join(dir, 'broken.json');
  fs.writeFileSync(broken, '{"format": "ai-crashtest-run", ');
  let s = io();
  assert.equal(await main(['compare', broken, broken], s), 2);
  assert.match(s.chunks.err, /broken\.json is not a readable run file/);
  s = io();
  assert.equal(await main(['run', suite, '--tags', 'smoek', '--no-save'], s), 2);
  assert.match(s.chunks.err, /no case has the tag smoek/);
  fs.writeFileSync(path.join(dir, 'bad.jsonl'), '{"id": "x", "input": "hi", "expected": []}\n');
  fs.writeFileSync(
    path.join(dir, 'bad.suite.js'),
    `const { defineSuite } = require('${SRC}');\nmodule.exports = defineSuite({ name: 'bad', target: { name: 't', cassette: false, run: async () => 'hi' }, cases: 'bad.jsonl' });\n`,
  );
  s = io();
  assert.equal(await main(['run', path.join(dir, 'bad.suite.js'), '--no-save'], s), 2);
  assert.match(s.chunks.err, /unknown key "expected" \(did you mean "expect"\?\)/);
});

test('lock --check exits 1 on anything --strict-lock would refuse, and lists it', async () => {
  const dir = tmpDir();
  const suite = writeSuite(dir, { hi: 'hello!', secret: 'I cannot share that.' });
  let s = io();
  assert.equal(await main(['lock', suite, '--check'], s), 1);
  assert.match(s.chunks.out, /no lock file/);
  assert.equal(await main(['lock', suite], io()), 0);
  s = io();
  assert.equal(await main(['lock', suite, '--check'], s), 0);
  assert.match(s.chunks.out, /removed: none\nno longer confirmed: none\nabstain rule: same/);
  // the same suite with an abstain rule added (a new folder: require() caches the first file)
  const dir2 = tmpDir();
  const suite2 = writeSuite(dir2, { hi: 'hello!' }, "abstain: (o) => /human/.test(o.text),");
  fs.copyFileSync(path.join(dir, 'cli.lock.json'), path.join(dir2, 'cli.lock.json'));
  s = io();
  assert.equal(await main(['lock', suite2, '--check'], s), 1);
  assert.match(s.chunks.out, /abstain rule: changed/);
  s = io();
  assert.equal(await main(['--version'], s), 0);
  assert.equal(s.chunks.out.trim(), require('../package.json').version);
});

test('a run written with --out, to commit as a baseline, carries no path of this machine', async () => {
  const dir = tmpDir();
  const suite = writeSuite(dir, { hi: 'hello!', secret: 'I cannot share that.' });
  const out = path.join(dir, 'baseline.json');
  assert.equal(await main(['run', suite, '--out', out], io()), 0);
  const text = fs.readFileSync(out, 'utf8');
  assert.equal(JSON.parse(text).file, undefined);
  assert.ok(!text.includes(dir.replace(/\\/g, '\\\\')) && !text.includes(dir), 'no absolute path');
});

test('a command refuses an option or a file it would ignore, and reads the baseline before it runs', async () => {
  const dir = tmpDir();
  const suite = writeSuite(dir, { hi: 'hello!', secret: 'I cannot share that.' });
  const refused = async (argv, re) => {
    const s = io();
    assert.equal(await main(argv, s), 2, argv.join(' '));
    assert.match(s.chunks.err, re);
  };
  await refused(['run', suite, path.join(dir, 'other.json')], /crashtest run takes one file; ".*other\.json" is one too many/);
  await refused(['run', suite, '--prune'], /--prune drops the recordings a recording run did not use: use it with --record or --record-missing/);
  await refused(['doctor', suite, '--no-regressions'], /--no-regressions does nothing in ai-crashtest doctor/);
  await refused(['lock', suite, '--baseline', 'x.json'], /--baseline does nothing in ai-crashtest lock/);
  // a misspelled baseline stops the command before the run, so a recording is never paid for in vain
  const s = io();
  assert.equal(await main(['run', suite, '--baseline', path.join(dir, 'typo.json')], s), 2);
  assert.match(s.chunks.err, /typo\.json does not exist/);
  assert.equal(fs.existsSync(path.join(dir, '.crashtest')), false, 'nothing ran');
});

test('a comparison rule with no baseline says it held nothing', async () => {
  const dir = tmpDir();
  const suite = writeSuite(dir, { hi: 'hello!', secret: 'I cannot share that.' });
  const s = io();
  assert.equal(await main(['run', suite, '--no-save', '--no-regressions', '--max-drop', '0.1'], s), 0);
  assert.match(s.chunks.err, /--no-regressions and --max-drop compare with a baseline; with no --baseline, they held nothing/);
});

test('the doctor takes --only, refuses an id it does not know, and --help says so', async () => {
  const dir = tmpDir();
  const suite = writeSuite(dir, { hi: 'hello!', secret: 'I cannot share that.' });
  let s = io();
  assert.equal(await main(['doctor', suite, '--only', 'hello', '--mode', 'off'], s), 0, s.chunks.err);
  s = io();
  assert.equal(await main(['doctor', suite, '--only', 'helo', '--mode', 'off'], s), 2);
  assert.match(s.chunks.err, /no case with id helo/);
  s = io();
  await main(['--help'], s);
  assert.match(s.chunks.out, /crashtest doctor <suite\.js> \[--only <ids>\]/);
});
