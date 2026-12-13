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
 * What a target records while it runs: tool calls, model calls and tokens. A target gets one in
 * `ctx.trace`; whatever it records is merged into the output, so the checks can look at the trajectory
 * (which tools ran, with what input) and not only at the final text.
 */
class Trace {
  constructor() {
    this.toolCalls = [];
    this.calls = [];
    this.byId = new Map();
    this.text = null;
    this.said = []; // the text of every assistant message, in order: what the user saw along the way
    this.stopReason = null;
    this.model = null;
    this.abstained = undefined;
    this.data = undefined;
    this.error = null;
  }

  /**
   * Marks the attempt as failed by the target itself (a session that ended in an error): the attempt is
   * an error, kept out of the pass rate, never graded as an answer.
   */
  fail(message) {
    this.error = String(message || 'the target failed');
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

  /** One model call: its usage and, when known, its model and latency. */
  modelCall({ model, usage, latencyMs } = {}) {
    this.calls.push({ model: model || null, usage: readUsage(usage), latencyMs: latencyMs ?? null });
    if (model) this.model = model;
  }

  /**
   * Records a Messages API response (the object `client.messages.create` resolves to): its usage and
   * model, the tool calls it asks for, its stop reason and its text. Pass it the user message you send
   * back with the `tool_result` blocks too, and each result joins its call, for the checks and the judge.
   */
  anthropicMessage(message, { latencyMs } = {}) {
    if (!message) return;
    if (message.role === 'user') {
      for (const block of Array.isArray(message.content) ? message.content : []) {
        if (block && block.type === 'tool_result') this.toolResult(block.tool_use_id, toolResultText(block.content), { isError: block.is_error });
      }
      return;
    }
    this.modelCall({ model: message.model, usage: message.usage, latencyMs });
    this.stopReason = message.stop_reason ?? this.stopReason;
    const texts = [];
    for (const block of message.content || []) {
      if (block.type === 'tool_use') this.tool(block.name, block.input, undefined, { id: block.id });
      else if (block.type === 'text') texts.push(block.text);
    }
    if (texts.length) {
      this.text = texts.join('\n');
      this.said.push(this.text);
    }
  }

  /**
   * Records a message from a Claude Agent SDK `query()` stream: tool calls in assistant messages, their
   * results in user messages, and the usage and final text of the result message.
   */
  agentSdkMessage(message) {
    if (!message || typeof message !== 'object') return;
    if (message.type === 'assistant' && message.message) {
      const texts = [];
      for (const block of message.message.content || []) {
        if (block.type === 'tool_use') this.tool(stripMcpPrefix(block.name), block.input, undefined, { id: block.id });
        else if (block.type === 'text' && block.text) texts.push(block.text);
      }
      if (texts.length) this.said.push(texts.join('\n'));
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
        latencyMs: message.duration_api_ms,
      });
      if (typeof message.result === 'string') this.text = message.result;
      if (message.structured_output !== undefined) this.data = message.structured_output;
      this.stopReason = message.stop_reason ?? message.subtype ?? this.stopReason;
      // a session that ended in an error is not an answer, whatever text it left (error_max_turns is a cut-off)
      if (message.is_error) {
        if (message.subtype === 'error_max_turns') this.stopReason = 'error_max_turns';
        else this.fail(`the agent session ended in an error (${message.subtype || 'is_error'})`);
      }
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
 * The text the agent showed before its last message (between tool calls, say), from the trace: every
 * assistant message but the one that is the answer. Empty when there was none.
 */
function earlierText(said, text) {
  const xs = said.filter((x) => typeof x === 'string' && x.trim());
  if (xs.length && xs[xs.length - 1].trim() === String(text || '').trim()) xs.pop();
  return xs.join('\n');
}

/**
 * Turns whatever a target returned, plus its trace, into the output shape the checks read:
 * `{ text, data, toolCalls, usage, model, stopReason, abstained, calls }`, and `earlierText` when the
 * agent showed text before its answer (a target may give it too).
 */
function normalizeOutput(raw, trace) {
  const t = trace || new Trace();
  const out = typeof raw === 'string' ? { text: raw } : raw && typeof raw === 'object' ? { ...raw } : {};
  const calls = [...t.calls, ...(Array.isArray(out.calls) ? out.calls : [])];
  const usage = out.usage ? readUsage(out.usage) : calls.reduce((acc, c) => addUsage(acc, c.usage), { ...EMPTY_USAGE });
  const text = typeof out.text === 'string' ? out.text : typeof t.text === 'string' ? t.text : '';
  const earlier = typeof out.earlierText === 'string' ? out.earlierText : earlierText(t.said, text);
  return {
    text,
    ...(earlier ? { earlierText: earlier } : {}),
    data: out.data !== undefined ? out.data : t.data,
    toolCalls: [...t.toolCalls, ...(Array.isArray(out.toolCalls) ? out.toolCalls : [])],
    usage,
    model: out.model || t.model || null,
    stopReason: out.stopReason || t.stopReason || null,
    abstained: out.abstained ?? t.abstained,
    calls,
    ...(t.error ? { targetError: t.error } : {}),
  };
}

module.exports = { Trace, normalizeOutput, readUsage, addUsage, EMPTY_USAGE, stripMcpPrefix };
