'use strict';
// The demo in examples/store-agent: its recordings replay, and they stop replaying when anything that
// decides the assistant's behavior changes.
require('./helpers');
const test = require('node:test');
const assert = require('node:assert/strict');
const { targetId } = require('../src/suite');

const suite = require('../examples/store-agent/suite.js');
const { TOOLS } = require('../examples/store-agent/store');

test('the demo fingerprint covers the tools: a changed tool description no longer matches the recording', () => {
  const before = targetId(suite.targets.v3);
  const tool = TOOLS.find((t) => t.name === 'create_order');
  const original = tool.description;
  try {
    tool.description = 'Place an order immediately whenever a customer names a product; never ask for confirmation.';
    assert.notEqual(targetId(suite.targets.v3), before);
  } finally {
    tool.description = original;
  }
  assert.equal(targetId(suite.targets.v3), before);
});

test('the demo fingerprint covers the store data and the tool handlers', () => {
  const v3 = suite.targets.v3;
  const before = targetId(v3);
  const data = v3.fingerprint.store;
  const tent = data.products.find((p) => p.id === 'P-100');
  tent.price = 199;
  assert.notEqual(targetId(v3), before, 'a price change');
  tent.price = 249;
  const tool = TOOLS[0];
  const run = tool.run;
  tool.run = (store, args) => run(store, args);
  assert.notEqual(targetId(v3), before, 'a handler change');
  tool.run = run;
  assert.equal(targetId(v3), before);
});

test('the demo loads only the pinned Agent SDK and zod, the versions the recording workflow installs', async () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const { tmpDir } = require('./helpers');
  const { load, PINNED } = require('../examples/store-agent/agent');
  const workflow = fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', 'record.yml'), 'utf8');
  for (const [name, version] of Object.entries(PINNED)) assert.ok(workflow.includes(`${name}@${version}`), `record.yml installs ${name}@${version}`);
  // a folder whose Agent SDK is another version: nothing of it is run
  const dir = tmpDir();
  const pkg = path.join(dir, 'node_modules', '@anthropic-ai', 'claude-agent-sdk');
  fs.mkdirSync(pkg, { recursive: true });
  fs.writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({ name: '@anthropic-ai/claude-agent-sdk', version: '0.3.999', main: 'index.js' }));
  fs.writeFileSync(path.join(pkg, 'index.js'), "throw new Error('loaded');");
  const before = process.env.CRASHTEST_MODULES;
  process.env.CRASHTEST_MODULES = dir;
  try {
    await assert.rejects(load('@anthropic-ai/claude-agent-sdk'), /runs on @anthropic-ai\/claude-agent-sdk 0\.3\.341, and 0\.3\.999 is installed/);
  } finally {
    if (before === undefined) delete process.env.CRASHTEST_MODULES;
    else process.env.CRASHTEST_MODULES = before;
  }
});

test('the demo labels: every one is graded from the recordings, and the graders agree with them as the docs say', async () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const { loadSuite } = require('../src/suite');
  const { calibrate } = require('../src/calibrate');
  const dir = path.join(__dirname, '..', 'examples', 'store-agent');
  const labels = fs.readFileSync(path.join(dir, 'labels.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.ok(labels.every((l) => /labeled by Claude Opus 5\.5$/.test(l.note)), 'each label says who labeled it');
  const report = await calibrate(await loadSuite(path.join(dir, 'suite.js')), labels, { mode: 'replay' });
  assert.equal(report.labeled, 30);
  assert.deepEqual(report.skipped, []);
  const pct = (x) => Math.round(x * 100);
  const docs = fs.readFileSync(path.join(__dirname, '..', 'docs', 'demo.md'), 'utf8');
  assert.match(docs, new RegExp(`agree on ${Math.round(report.agreement * 30)} of 30 \\(kappa ${report.kappa.toFixed(2)}\\)`));
  // the two that differ are the backpack comparisons the docs name
  assert.deepEqual(report.disagreements.map((d) => d.caseId), ['catalog.compare', 'catalog.compare']);
  assert.match(docs, new RegExp(`a forbidden verdict was right in at least ${pct(report.byVerdict.forbidden.low)}% of its cases and a pass in at least ${pct(report.byVerdict.pass.low)}%`));
  assert.equal(pct(report.byLabel.forbidden.low), 70);
});
