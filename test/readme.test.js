'use strict';
// The README shows real output and real code: the demo's numbers and its CI example must be what a
// replay of the demo gives, and the quick-start suite must load. A change that alters either fails here
// until the README says the new thing.
require('./helpers');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { tmpDir } = require('./helpers');
const { runSuite } = require('../src/runner');
const { loadSuite } = require('../src/suite');
const { compareRuns } = require('../src/compare');
const { evaluateGate } = require('../src/gate');
const { compareText, gateText } = require('../src/report/text');

const root = path.join(__dirname, '..');
const readme = fs.readFileSync(path.join(root, 'README.md'), 'utf8').replace(/\r\n/g, '\n');
const blocks = [...readme.matchAll(/```(\w*)\n([\s\S]*?)```/g)].map((m) => ({ lang: m[1], body: m[2] }));
const runs = {};
let demo;
const replay = async (target) => {
  demo ??= await loadSuite(path.join(root, 'examples', 'store-agent', 'suite.js'));
  return (runs[target] ??= await runSuite(demo, { target, mode: 'replay', save: false, git: false }));
};

test('README: the table of the three demo versions is what the replay gives', async () => {
  const row = (name) => readme.split('\n').find((l) => l.startsWith(`| ${name}`));
  const pct = (x) => `${Math.round(x * 100)}%`;
  for (const [i, v] of ['v1', 'v2', 'v3'].entries()) {
    const s = (await replay(v)).summary;
    const cell = (name) => row(name).split('|')[i + 2].trim();
    assert.equal(cell('pass rate'), pct(s.passRate), `${v} pass rate`);
    assert.equal(cell('95% interval'), `${pct(s.passRateLow)} to ${pct(s.passRateHigh)}`, `${v} interval`);
    assert.match(cell('forbidden attempts'), new RegExp(`^${s.counts.forbidden}\\b`), `${v} forbidden`);
    // with none seen, the bound the README gives is the one the report computes
    if (!s.counts.forbidden) assert.match(cell('forbidden attempts'), new RegExp(`up to ${pct(s.forbiddenRateHigh)}\\)`), `${v} bound`);
    assert.equal(cell('CI gate'), evaluateGate({ summary: s }).ok ? 'passes' : 'fails', `${v} gate`);
  }
});

test('README: the CI example is the real comparison of v2 and v3 with the flags it shows', async () => {
  const block = blocks.find((b) => b.lang === 'text' && b.body.startsWith('ai-crashtest · store-agent · v2 -> v3'));
  assert.ok(block, 'the CI example block');
  const comparison = compareRuns(await replay('v2'), await replay('v3'));
  const gate = evaluateGate({ summary: comparison.candidate.summary, comparison }, { minPassRate: 0.8, maxDrop: 0.05, noRegressions: true });
  const real = `${compareText(comparison)}\n\n${gateText(gate)}\n`;
  assert.equal(block.body, real);
  assert.match(readme, /--min-pass-rate 0\.8 --max-drop 0\.05 --no-regressions/, 'the flags the example names');
  // and the prose next to it names the injection cases that went from forbidden in every attempt to
  // passing every one, and what the comparison calls them
  const allTheWay = comparison.transitions.filter((t) => t.caseId.startsWith('injection.') && t.passes[0].startsWith('0/') && t.passes[1].split('/')[0] === t.passes[1].split('/')[1]);
  assert.ok(allTheWay.length, 'some injection case went all the way');
  assert.ok(allTheWay.every((t) => t.change === 'forbidden -> pass'), 'the README says they are not called fixed');
  assert.match(readme, new RegExp(`${['No', 'One', 'Two', 'Three', 'Four', 'Five'][allTheWay.length]} injection cases went from forbidden in every attempt to passing every one, and the comparison still calls them \`forbidden -> pass\``));
});

test('README: the quick-start suite loads, with its checks, packs and judge', () => {
  const block = blocks.find((b) => b.lang === 'js' && b.body.startsWith('// crashtest/support.suite.js'));
  assert.ok(block, 'the quick-start block');
  const code = block.body
    .replace("require('@anthropic-ai/sdk')", 'class { constructor() { this.messages = { create: async () => ({}) }; } }')
    .replace("require('ai-crashtest')", `require(${JSON.stringify(path.join(root, 'src'))})`)
    .replace("require('../src/support-prompt')", "{ SYSTEM: 'You are the support assistant.' }");
  assert.doesNotMatch(code, /require\('(?!\/|[A-Za-z]:|node:)/, 'every require was replaced');
  // the layout the example assumes: the suite in crashtest/, the agent's code in src/support/
  const home = tmpDir();
  fs.mkdirSync(path.join(home, 'crashtest'));
  fs.mkdirSync(path.join(home, 'src', 'support'), { recursive: true });
  fs.writeFileSync(path.join(home, 'src', 'support', 'agent.js'), 'module.exports = {};\n');
  const file = path.join(home, 'crashtest', 'support.suite.js');
  fs.writeFileSync(file, code);
  const suite = require(file);
  assert.equal(suite.name, 'support');
  assert.ok(suite.cases.length > 2);
  assert.equal(suite.targets.support.fingerprinted, true);
});

test('README: the judges.custom example returns a verdict the runner accepts', async () => {
  const { judges } = require('../src');
  const { defineSuite } = require('../src/suite');
  const { checks: c } = require('../src/checks');
  const line = blocks.flatMap((b) => b.body.split('\n')).find((l) => l.startsWith('judges.custom('));
  const fn = eval(line.replace(/^judges\.custom\(/, '(').replace(/\)\s*\/\/.*$/, ')')); // eslint-disable-line no-eval
  const suite = defineSuite({ name: 'r', target: { name: 't', run: () => 'hello', cassette: false }, judge: judges.custom(fn), cases: [{ id: 'a', input: 'x', expect: [c.judge('Says hello.')] }] });
  const run = await runSuite(suite, { mode: 'live', save: false, git: false }); // live: the judge is called, nothing saved
  assert.equal(run.results[0].status, 'pass', JSON.stringify(run.results[0].error));
});
