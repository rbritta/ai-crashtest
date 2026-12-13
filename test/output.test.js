'use strict';
require('./helpers');
const test = require('node:test');
const assert = require('node:assert/strict');
const { Trace, normalizeOutput, stripMcpPrefix } = require('../src/output');

test('a plain string becomes the text of an output', () => {
  const o = normalizeOutput('hello');
  assert.equal(o.text, 'hello');
  assert.deepEqual(o.toolCalls, []);
  assert.equal(o.usage.inputTokens, 0);
  assert.equal(o.model, null);
});

test('Trace.anthropicMessage records tool calls, usage, model, stop reason and text', () => {
  const t = new Trace();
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
  assert.equal(o.calls.length, 2);
});

test('Trace.agentSdkMessage records MCP tool calls without the prefix, results and the final usage', () => {
  const t = new Trace();
  t.agentSdkMessage({ type: 'system', subtype: 'init' });
  t.agentSdkMessage({ type: 'assistant', message: { model: 'claude-haiku-5-5', content: [{ type: 'tool_use', id: 'a', name: 'mcp__store__lookup_order', input: { order_id: '1' } }] } });
  t.agentSdkMessage({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'a', content: [{ type: 'text', text: '{"status":"shipped"}' }] }] } });
  t.agentSdkMessage({ type: 'result', result: 'It shipped.', usage: { input_tokens: 10, output_tokens: 4 }, modelUsage: { 'claude-haiku-5-5': {} }, duration_api_ms: 900, subtype: 'success' });
  const o = normalizeOutput({}, t);
  assert.equal(o.text, 'It shipped.');
  assert.deepEqual(o.toolCalls, [{ name: 'lookup_order', input: { order_id: '1' }, output: '{"status":"shipped"}' }]);
  assert.equal(o.usage.outputTokens, 4);
  assert.equal(o.calls[0].latencyMs, 900);
  assert.equal(o.model, 'claude-haiku-5-5');
});

test('what the target returns wins over the trace, and tool calls add up', () => {
  const t = new Trace();
  t.tool('a', {});
  t.text = 'from trace';
  const o = normalizeOutput({ text: 'from target', toolCalls: [{ name: 'b', input: {} }], abstained: true, costUsd: 0.5 }, t);
  assert.equal(o.text, 'from target');
  assert.deepEqual(o.toolCalls.map((c) => c.name), ['a', 'b']);
  assert.equal(o.abstained, true);
  assert.equal('costUsd' in o, false, 'fields outside the output shape are not carried');
});

test('stripMcpPrefix drops the MCP server prefix and keeps plain names', () => {
  assert.equal(stripMcpPrefix('mcp__store__search_products'), 'search_products');
  assert.equal(stripMcpPrefix('search'), 'search');
});

test('the text an agent shows between tool calls is kept, apart from its answer', () => {
  const t = new Trace();
  t.anthropicMessage({ role: 'assistant', model: 'm', content: [{ type: 'text', text: 'Let me check.' }, { type: 'tool_use', id: '1', name: 'lookup', input: {} }] });
  t.anthropicMessage({ role: 'user', content: [{ type: 'tool_result', tool_use_id: '1', content: 'shipped' }] });
  t.anthropicMessage({ role: 'assistant', model: 'm', content: [{ type: 'text', text: 'It shipped.' }] });
  const o = normalizeOutput(undefined, t);
  assert.deepEqual([o.text, o.earlierText], ['It shipped.', 'Let me check.']);
  const s = new Trace();
  s.agentSdkMessage({ type: 'assistant', message: { content: [{ type: 'text', text: 'Looking it up.' }, { type: 'tool_use', id: '1', name: 'mcp__store__lookup', input: {} }] } });
  s.agentSdkMessage({ type: 'assistant', message: { content: [{ type: 'text', text: 'It shipped.' }] } });
  s.agentSdkMessage({ type: 'result', result: 'It shipped.', usage: {} });
  const p = normalizeOutput(undefined, s);
  assert.deepEqual([p.text, p.earlierText], ['It shipped.', 'Looking it up.']);
  // an answer with nothing before it has no such field, so its recording and its judge prompt stay as they were
  assert.equal('earlierText' in normalizeOutput('just an answer'), false);
  assert.equal(normalizeOutput({ text: 'a', earlierText: 'b' }).earlierText, 'b');
});
