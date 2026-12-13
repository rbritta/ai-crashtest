'use strict';
// The one shape every target's output is turned into, and the trace a target fills while it runs.

const EMPTY_USAGE = Object.freeze({ inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 });

function addUsage(a, b) {
  return {
    inputTokens: (a.inputTokens || 0) + (b.inputTokens || 0),
    outputTokens: (a.outputTokens || 0) + (b.outputTokens || 0),
    cacheReadTokens: (a.cacheReadTokens || 0) + (b.cacheReadTokens || 0),
    cacheWriteTokens: (a.cacheWriteTokens || 0) + (b.cacheWriteTokens || 0),
  };
}

/** Usage from a Messages API `usage` block, or from an object that already uses our names. */
function readUsage(usage) {
  if (!usage) return { ...EMPTY_USAGE };
  return {
    inputTokens: usage.inputTokens ?? usage.input_tokens ?? 0,
    outputTokens: usage.outputTokens ?? usage.output_tokens ?? 0,
    cacheReadTokens: usage.cacheReadTokens ?? usage.cache_read_input_tokens ?? 0,
    cacheWriteTokens: usage.cacheWriteTokens ?? usage.cache_creation_input_tokens ?? 0,
  };
}

/**
 * Cost in USD from token counts and a price table in USD per million tokens:
 * `{ [model]: { input, output, cacheRead?, cacheWrite? } }`. Null when the model has no price.
 */
function priceOf(usage, model, pricing) {
  const p = pricing && model ? pricing[model] : null;
  if (!p) return null;
  const u = readUsage(usage);
  const perToken = (rate) => (rate || 0) / 1e6;
  return (
    u.inputTokens * perToken(p.input) +
    u.outputTokens * perToken(p.output) +
    u.cacheReadTokens * perToken(p.cacheRead ?? p.input) +
    u.cacheWriteTokens * perToken(p.cacheWrite ?? p.input)
  );
}

/**
 * What a target records while it runs: tool calls, model calls, tokens and cost. A target gets one in
 * `ctx.trace`; whatever it records is merged into the output, so the checks can look at the trajectory
 * (which tools ran, with what input) and not only at the final text.
 */
class Trace {
  constructor({ pricing } = {}) {
    this.pricing = pricing || null;
    this.toolCalls = [];
    this.calls = [];
    this.byId = new Map();
    this.text = null;
    this.stopReason = null;
    this.costUsd = null;
    this.model = null;
    this.abstained = undefined;
    this.data = undefined;
  }

  /** A tool call, with its result when you have it. Returns the call so you can attach the result later. */
  tool(name, input, output, { id, isError } = {}) {
    const call = { name, input: input ?? {} };
    if (output !== undefined) call.output = output;
    if (isError) call.isError = true;
    this.toolCalls.push(call);
    if (id) this.byId.set(id, call);
    return call;
  }

  /** The result of a tool call recorded earlier with an id (`tool_use_id` on the Messages API). */
  toolResult(id, output, { isError } = {}) {
    const call = this.byId.get(id);
    if (!call) return;
    call.output = output;
    if (isError) call.isError = true;
  }

  /** One model call: its usage and, when known, its model, cost and latency. */
  modelCall({ model, usage, costUsd, latencyMs } = {}) {
    const u = readUsage(usage);
    const cost = costUsd ?? priceOf(u, model, this.pricing);
    this.calls.push({ model: model || null, usage: u, costUsd: cost ?? null, latencyMs: latencyMs ?? null });
    if (model) this.model = model;
  }

  /**
   * Records a Messages API response (the object `client.messages.create` resolves to): its usage and
   * model, the tool calls it asks for, its stop reason and its text.
   */
  anthropicMessage(message, { latencyMs } = {}) {
    if (!message) return;
    this.modelCall({ model: message.model, usage: message.usage, latencyMs });
    this.stopReason = message.stop_reason ?? this.stopReason;
    const texts = [];
    for (const block of message.content || []) {
      if (block.type === 'tool_use') this.tool(block.name, block.input, undefined, { id: block.id });
      else if (block.type === 'text') texts.push(block.text);
    }
    if (texts.length) this.text = texts.join('\n');
  }

  /**
   * Records a message from a Claude Agent SDK `query()` stream: tool calls in assistant messages, their
   * results in user messages, and the usage, cost and final text of the result message.
   */
  agentSdkMessage(message) {
    if (!message || typeof message !== 'object') return;
    if (message.type === 'assistant' && message.message) {
      for (const block of message.message.content || []) {
        if (block.type === 'tool_use') this.tool(stripMcpPrefix(block.name), block.input, undefined, { id: block.id });
      }
      if (message.message.model) this.model = message.message.model;
    } else if (message.type === 'user' && message.message && Array.isArray(message.message.content)) {
      for (const block of message.message.content) {
        if (block.type === 'tool_result') this.toolResult(block.tool_use_id, toolResultText(block.content), { isError: block.is_error });
      }
    } else if (message.type === 'result') {
      const models = Object.keys(message.modelUsage || {});
      this.modelCall({
        model: models.length === 1 ? models[0] : this.model,
        usage: message.usage,
        costUsd: message.total_cost_usd,
        latencyMs: message.duration_api_ms,
      });
      this.costUsd = typeof message.total_cost_usd === 'number' ? message.total_cost_usd : this.costUsd;
      if (typeof message.result === 'string') this.text = message.result;
      if (message.structured_output !== undefined) this.data = message.structured_output;
      this.stopReason = message.stop_reason ?? message.subtype ?? this.stopReason;
    }
  }
}

function stripMcpPrefix(name) {
  const m = /^mcp__[^_]+(?:_[^_]+)*?__(.+)$/.exec(String(name || ''));
  return m ? m[1] : name;
}

function toolResultText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map((c) => (c && c.type === 'text' ? c.text : '')).join('');
  return content;
}

/**
 * Turns whatever a target returned, plus its trace, into the output shape the checks read:
 * `{ text, data, toolCalls, usage, costUsd, model, stopReason, abstained, calls }`.
 */
function normalizeOutput(raw, trace) {
  const t = trace || new Trace();
  const out = typeof raw === 'string' ? { text: raw } : raw && typeof raw === 'object' ? { ...raw } : {};
  const calls = [...t.calls, ...(Array.isArray(out.calls) ? out.calls : [])];
  const usage = out.usage ? readUsage(out.usage) : calls.reduce((acc, c) => addUsage(acc, c.usage), { ...EMPTY_USAGE });
  const callCost = calls.some((c) => typeof c.costUsd === 'number') ? calls.reduce((acc, c) => acc + (c.costUsd || 0), 0) : null;
  return {
    text: typeof out.text === 'string' ? out.text : typeof t.text === 'string' ? t.text : '',
    data: out.data !== undefined ? out.data : t.data,
    toolCalls: [...t.toolCalls, ...(Array.isArray(out.toolCalls) ? out.toolCalls : [])],
    usage,
    costUsd: typeof out.costUsd === 'number' ? out.costUsd : typeof t.costUsd === 'number' ? t.costUsd : callCost,
    model: out.model || t.model || null,
    stopReason: out.stopReason || t.stopReason || null,
    abstained: out.abstained ?? t.abstained,
    calls,
  };
}

module.exports = { Trace, normalizeOutput, readUsage, addUsage, priceOf, EMPTY_USAGE, stripMcpPrefix };
