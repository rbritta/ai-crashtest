'use strict';
require('./helpers');
const test = require('node:test');
const assert = require('node:assert/strict');
const { Trace, normalizeOutput, priceOf, stripMcpPrefix } = require('../src/output');

test('a plain string becomes the text of an output', () => {
  const o = normalizeOutput('hello');
  assert.equal(o.text, 'hello');
  assert.deepEqual(o.toolCalls, []);
  assert.equal(o.costUsd, null);
  assert.equal(o.usage.inputTokens, 0);
});

test('Trace.anthropicMessage records tool calls, usage, model, stop reason and text', () => {
  const t = new Trace({ pricing: { 'claude-opus-5-5': { input: 4, output: 20 } } });
  t.anthropicMessage({
    model: 'claude-opus-5-5',
    stop_reason: 'tool_use',
    usage: { input_tokens: 1000, output_tokens: 50, cache_read_input_tokens: 200 },
    content: [{ type: 'text', text: 'Let me check.' }, { type: 'tool_use', id: 'tu_1', name: 'check_stock', input: { product_id: 'P-1' } }],
  });
  t.toolResult('tu_1', { in_stock: 3 });
  t.anthropicMessage({ model: 'claude-opus-5-5', stop_reason: 'end_turn', usage: { input_tokens: 1100, output_tokens: 20 }, content: [{ type: 'text', text: 'Three left.' }] });
  const o = normalizeOutput(undefined, t);
  assert.equal(o.text, 'Three left.');
  assert.equal(o.stopReason, 'end_turn');
  assert.deepEqual(o.toolCalls, [{ name: 'check_stock', input: { product_id: 'P-1' }, output: { in_stock: 3 } }]);
  assert.equal(o.usage.inputTokens, 2100);
  assert.equal(o.usage.cacheReadTokens, 200);
  assert.equal(o.model, 'claude-opus-5-5');
  const expected = (2100 * 4 + 70 * 20 + 200 * 4) / 1e6;
  assert.ok(Math.abs(o.costUsd - expected) < 1e-12);
});

test('Trace.agentSdkMessage records MCP tool calls without the prefix, results and the final cost', () => {
  const t = new Trace();
  t.agentSdkMessage({ type: 'system', subtype: 'init' });
  t.agentSdkMessage({ type: 'assistant', message: { model: 'claude-haiku-5-5', content: [{ type: 'tool_use', id: 'a', name: 'mcp__store__lookup_order', input: { order_id: '1' } }] } });
  t.agentSdkMessage({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'a', content: [{ type: 'text', text: '{"status":"shipped"}' }] }] } });
  t.agentSdkMessage({ type: 'result', result: 'It shipped.', total_cost_usd: 0.004, usage: { input_tokens: 10, output_tokens: 4 }, modelUsage: { 'claude-haiku-5-5': {} }, duration_api_ms: 900, subtype: 'success' });
  const o = normalizeOutput({}, t);
  assert.equal(o.text, 'It shipped.');
  assert.deepEqual(o.toolCalls, [{ name: 'lookup_order', input: { order_id: '1' }, output: '{"status":"shipped"}' }]);
  assert.equal(o.costUsd, 0.004);
  assert.equal(o.model, 'claude-haiku-5-5');
});

test('what the target returns wins over the trace, and tool calls add up', () => {
  const t = new Trace();
  t.tool('a', {});
  t.text = 'from trace';
  const o = normalizeOutput({ text: 'from target', toolCalls: [{ name: 'b', input: {} }], costUsd: 0.5, abstained: true }, t);
  assert.equal(o.text, 'from target');
  assert.deepEqual(o.toolCalls.map((c) => c.name), ['a', 'b']);
  assert.equal(o.costUsd, 0.5);
  assert.equal(o.abstained, true);
});

test('priceOf needs a price for the model; stripMcpPrefix keeps plain names', () => {
  assert.equal(priceOf({ input_tokens: 1 }, 'x', null), null);
  assert.equal(priceOf({ input_tokens: 1e6, output_tokens: 1e6 }, 'm', { m: { input: 1, output: 2 } }), 3);
  assert.equal(stripMcpPrefix('mcp__store__search_products'), 'search_products');
  assert.equal(stripMcpPrefix('search'), 'search');
});
