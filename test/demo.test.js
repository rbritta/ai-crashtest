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
