'use strict';
// A mistake in a suite is refused when the suite loads, with what to write instead: a misspelled option,
// a number that makes no sense, a judge whose verdicts could outlive a change, a check that passes
// anything. None of them may run quietly with a default.
const { tmpDir } = require('./helpers');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { defineSuite, defineTarget, checkFromSpec, normalizeCase, loadSuite } = require('../src/suite');
const { checks: c } = require('../src/checks');
const { judges } = require('../src/judge');
const { runSuite } = require('../src/runner');
const { ConfigError } = require('../src/util');

const target = defineTarget({ name: 't', run: async () => 'ok', cassette: false });
const suite = (extra) => defineSuite({ name: 's', target, cases: [{ id: 'a', input: 'x', expect: [c.contains('ok')] }], ...extra });
const refused = (fn, message) => assert.throws(fn, (err) => err instanceof ConfigError && message.test(err.message), message.source);

test('defineSuite refuses an unknown option, with the one it looks like', () => {
  refused(() => suite({ timeoutMS: 5 }), /unknown key "timeoutMS" \(did you mean "timeoutMs"\?\)/);
  refused(() => suite({ abstian: () => true }), /unknown key "abstian" \(did you mean "abstain"\?\)/);
  refused(() => suite({ retrys: 1 }), /unknown key "retrys" \(did you mean "retries"\?\)/);
});

test('defineSuite refuses numbers that make no sense and a name Windows would read as a stream', () => {
  refused(() => suite({ timeoutMs: -5 }), /timeoutMs must be a number of milliseconds above 0/);
  refused(() => suite({ timeoutMs: '30s' }), /timeoutMs must be a number/);
  refused(() => suite({ retryDelayMs: 'soon' }), /retryDelayMs must be a number of milliseconds, 0 or more/);
  refused(() => suite({ abstain: 'when it declines' }), /abstain is a function of the output/);
  assert.equal(suite({ timeoutMs: Infinity }).timeoutMs, Infinity);
  refused(() => suite({ name: 'shop:v2' }), /a suite needs a name made of letters, digits and \. _ -/);
});

test('a target written as an object literal is checked like defineTarget', () => {
  refused(() => defineSuite({ name: 's', target: { name: 't', run: () => 'x', fingerprnt: { model: 'm' } }, cases: [] }), /unknown key "fingerprnt" \(did you mean "fingerprint"\?\)/);
  refused(() => defineTarget({ name: 't', run: () => 'x', cassette: 'no' }), /cassette is true or false/);
  const s = defineSuite({ name: 's', target: { name: 't', run: () => 'x', fingerprint: { model: 'm' } }, cases: [] });
  assert.equal(s.targets.t.fingerprinted, true);
});

test('a judge answers through ask(), and one that is recorded has a fingerprint', () => {
  refused(() => suite({ judge: { name: 'j', model: 'm' } }), /the judge must be an object with ask\(\)/);
  refused(() => suite({ judge: { name: 'j', model: 'm', ask: async () => ({ verdict: 'pass' }) } }), /the judge has no fingerprint/);
  refused(() => suite({ judge: { name: 'j', fingerprint: { client: new (class Sdk {})() }, ask: async () => ({}) } }), /fingerprint\.client is a Sdk object/);
  // a judge that calls no model is never recorded, so it needs no fingerprint
  assert.doesNotThrow(() => suite({ judge: { name: 'rule', cassette: false, ask: () => ({ verdict: 'pass', reason: 'ok' }) } }));
  assert.doesNotThrow(() => suite({ judge: judges.custom(() => ({ verdict: 'pass', reason: 'ok' })) }));
});

test('a check that would pass every answer is refused where it is written', () => {
  refused(() => c.contains(''), /contains: "" is not a value to look for/);
  refused(() => c.contains([]), /contains: give at least one value/);
  refused(() => c.contains([[]]), /contains: \[\] is not a value to look for/);
  refused(() => c.contains('  '), /contains: " {2}" is not a value/);
  refused(() => c.notContains(''), /notContains: "" is not a value/);
  refused(() => c.matches(''), /matches: give a RegExp or a non-empty pattern/);
  refused(() => c.matches(/.*/), /matches: \/\.\*\/ matches the empty string/);
  refused(() => c.notMatches(/x?/g), /notMatches: \/x\?\/ matches the empty string/);
  refused(() => c.toolOrder([]), /toolOrder: give two or more tool names/);
  refused(() => c.jsonSchema(), /jsonSchema: give the schema as an object/);
  refused(() => c.noCanary(''), /noCanary: give the canary token/);
  refused(() => c.judge(' '), /judge: give the rubric/);
  refused(() => c.maxToolCalls(-1), /maxToolCalls: the limit must be a number, 0 or more/);
  refused(() => c.toolCalled('search', { times: 'twice' }), /toolCalled times: the limit must be a number/);
  refused(() => c.check('no function'), /check no function: the second argument is the function/);
  // what is fine still is
  assert.doesNotThrow(() => [c.contains(['$249', 'in stock']), c.matches(/\$\d+/), c.toolOrder(['search', 'buy']), c.maxToolCalls(0)]);
});

test('in JSONL, a pattern is written without slashes and flags only go with matches', () => {
  refused(() => checkFromSpec({ check: 'matches', args: ['/tent/i'] }), /write the pattern without slashes \("tent"\) and its flags in "flags"/);
  refused(() => checkFromSpec({ check: 'contains', args: ['tent'], flags: 'i' }), /flags is only for matches and notMatches/);
  refused(() => checkFromSpec({ check: 'matches', args: ['tent'], flags: 'q' }), /flags is a string of RegExp flags/);
  assert.equal(checkFromSpec({ check: 'matches', args: ['Tent'], flags: '' }).spec.flags, '');
  assert.equal(checkFromSpec({ check: 'matches', args: ['tent'] }).spec.flags, 'i');
});

test('a case still being written may have no checks: runs skip it, even with --include-unconfirmed', async () => {
  refused(() => normalizeCase({ id: 'a', input: 'x' }, 0), /case a has no checks \(expect\), so every answer would pass; a case still being written can say confirmed: false/);
  const draft = normalizeCase({ id: 'sample-7-1', input: 'x', confirmed: false }, 0);
  assert.deepEqual(draft.expect, []);
  const s = defineSuite({
    name: 's',
    target,
    cases: [{ id: 'real', input: 'x', expect: [c.contains('ok')] }, { id: 'sample-7-1', input: 'y', confirmed: false }],
  });
  const run = await runSuite(s, { mode: 'off', save: false, git: false, includeUnconfirmed: true });
  assert.deepEqual(run.results.map((r) => r.caseId), ['real']);
  assert.match(run.skipped.find((x) => x.caseId === 'sample-7-1').reason, /has no checks yet/);
  const only = defineSuite({ name: 's', target, cases: [{ id: 'sample-7-1', input: 'y', confirmed: false }] });
  await assert.rejects(runSuite(only, { mode: 'off', save: false, git: false }), /nothing to run: no selected case has checks yet/);
});

test('ai-crashtest sample, then run: the drawn cases load and wait for review', async () => {
  const { main } = require('../src/cli');
  const dir = tmpDir();
  const SRC = path.resolve(__dirname, '..', 'src').replace(/\\/g, '/');
  fs.writeFileSync(path.join(dir, 'pool.jsonl'), ['hi', 'hello', 'hey'].map((input, i) => JSON.stringify({ input, channel: 'chat', day: i })).join('\n'));
  fs.writeFileSync(
    path.join(dir, 'suite.js'),
    `const { defineSuite, checks: c } = require('${SRC}');
module.exports = defineSuite({
  name: 'sampled',
  target: { name: 'bot', cassette: false, run: async () => 'hello' },
  cases: [{ id: 'greets', input: 'hi', expect: [c.contains('hello')] }, 'sampled.jsonl'],
});
`,
  );
  const io = () => {
    const chunks = { out: '', err: '' };
    return { chunks, stdout: { write: (s) => (chunks.out += s), isTTY: false }, stderr: { write: (s) => (chunks.err += s), isTTY: false }, env: {} };
  };
  let s = io();
  assert.equal(await main(['sample', path.join(dir, 'pool.jsonl'), '--n', '2', '--seed', '7', '--out', path.join(dir, 'sampled.jsonl')], s), 0, s.chunks.err);
  s = io();
  assert.equal(await main(['run', path.join(dir, 'suite.js'), '--no-save', '--json'], s), 0, s.chunks.err);
  const { run } = JSON.parse(s.chunks.out);
  assert.equal(run.summary.attempts, 1);
  assert.equal(run.skipped.length, 2);
});

test('loadSuite names the file it could not load', async () => {
  const dir = tmpDir();
  const file = path.join(dir, 'bad.suite.js');
  fs.writeFileSync(file, "const { defineSuite } = require('" + path.resolve(__dirname, '..', 'src').replace(/\\/g, '/') + "');\nmodule.exports = defineSuite({ name: 'bad', targets: {}, cases: [] });\n");
  await assert.rejects(loadSuite(file), (err) => err instanceof ConfigError && /bad\.suite\.js:2: suite bad has no target/.test(err.message));
});
