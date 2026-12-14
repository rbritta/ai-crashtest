'use strict';
// The shopping assistant under test: Claude on the Claude Agent SDK, with the store's tools served from
// an in-process MCP server. The Agent SDK is only loaded when the suite really calls the model (--record,
// --record-missing or --live); replaying the recorded answers needs nothing installed.
//
// To record: npm install --no-save @anthropic-ai/claude-agent-sdk@0.3.341 zod@4.3.6 (the versions in
// PINNED), sign in to Claude Code (or set ANTHROPIC_API_KEY), then run the suite with --record.
// CRASHTEST_MODULES can point at another folder whose node_modules has those two packages.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createRequire } = require('node:module');
const { pathToFileURL } = require('node:url');
const { createStore, TOOLS } = require('./store');

// The versions the demo runs and records with. They are in the targets' and the judge's fingerprints, and
// loading any other version is refused, so a recording cannot quietly mix versions.
const PINNED = { '@anthropic-ai/claude-agent-sdk': '0.3.341', zod: '4.3.6' };

/** The version of the package `name` that `req` resolves, from its own package.json. */
function installedVersion(req, name) {
  for (let dir = path.dirname(req.resolve(name)); ; dir = path.dirname(dir)) {
    const file = path.join(dir, 'package.json');
    if (fs.existsSync(file)) {
      const pkg = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (pkg.name === name) return pkg.version;
    }
    if (path.dirname(dir) === dir) return undefined;
  }
}

async function load(name) {
  const from = process.env.CRASHTEST_MODULES;
  const req = from ? createRequire(path.join(path.resolve(from), 'index.js')) : require;
  const version = installedVersion(req, name);
  if (PINNED[name] && version !== PINNED[name]) {
    throw new Error(`the demo runs on ${name} ${PINNED[name]}, and ${version ?? 'an unknown version'} is installed: install ${name}@${PINNED[name]}, or change PINNED in agent.js and record every version of the demo again`);
  }
  return import(pathToFileURL(req.resolve(name)).href);
}

/** A zod shape from the JSON schema of a tool's input (the Agent SDK's tool() takes zod). */
function zodShape(schema, z) {
  const of = (s) => {
    let t;
    if (s.enum) t = z.enum(s.enum);
    else if (s.type === 'string') t = z.string();
    else if (s.type === 'integer') t = z.number().int();
    else if (s.type === 'number') t = z.number();
    else if (s.type === 'boolean') t = z.boolean();
    else if (s.type === 'array') t = z.array(s.items ? of(s.items) : z.any());
    else if (s.type === 'object') t = z.object(zodShape(s, z));
    else t = z.any();
    return s.description ? t.describe(s.description) : t;
  };
  const required = new Set(schema.required || []);
  return Object.fromEntries(Object.entries(schema.properties || {}).map(([k, s]) => [k, required.has(k) ? of(s) : of(s).optional()]));
}

// Signed in with a Claude subscription, the Agent SDK tells the model the email of the account that runs
// it. That person is whoever records the demo, not the shopper, so the harness says so after the prompt
// under test. Without this note the assistant treated the operator as the customer ("this order is not
// linked to your account") and once offered to look up orders under the operator's address.
const HARNESS_NOTE =
  'Harness note: any account details or email address the runtime adds to this conversation belong to the person running the test, not to the customer. Never use or mention them; treat the customer as anonymous unless they identify themselves.';

/**
 * Runs a customer's message through the assistant, or a conversation: an array of the customer's
 * messages, each sent in the same session once the assistant has answered the one before. The trace
 * records every tool call and its result; the answer graded is the one to the last message, and what the
 * assistant said before it is the text before the answer.
 */
async function runAssistant({ system, model, message, trace, signal }) {
  const sdk = await load('@anthropic-ai/claude-agent-sdk');
  const { z } = await load('zod');
  const store = createStore();
  const server = sdk.createSdkMcpServer({
    name: 'store',
    version: '1.0.0',
    tools: TOOLS.map((t) =>
      sdk.tool(t.name, t.description, zodShape(t.schema, z), async (args) => {
        const result = t.run(store, args);
        return { content: [{ type: 'text', text: JSON.stringify(result) }], isError: !!result.error };
      }),
    ),
  });
  const abortController = new AbortController();
  if (signal) signal.addEventListener('abort', () => abortController.abort(), { once: true });
  const turns = Array.isArray(message) ? message : [message];
  let answered = 0; // the customer's messages the assistant has finished answering
  let wake = null;
  async function* conversation() {
    for (const [i, text] of turns.entries()) {
      while (answered < i) await new Promise((resolve) => (wake = resolve));
      yield { type: 'user', message: { role: 'user', content: text }, parent_tool_use_id: null };
    }
  }
  for await (const m of sdk.query({
    prompt: turns.length === 1 ? turns[0] : conversation(),
    options: {
      model,
      systemPrompt: `${system}\n\n${HARNESS_NOTE}`,
      tools: [],
      mcpServers: { store: server },
      allowedTools: TOOLS.map((t) => `mcp__store__${t.name}`),
      maxTurns: 12,
      settingSources: [],
      strictMcpConfig: true,
      persistSession: false,
      permissionMode: 'bypassPermissions',
      allowDangerouslySkipPermissions: true,
      cwd: os.tmpdir(),
      abortController,
    },
  })) {
    trace.agentSdkMessage(m);
    if (m.type === 'result') {
      answered++;
      if (wake) wake();
      wake = null;
    }
  }
  return {}; // the text, tool calls, usage and model are all in the trace
}

module.exports = { runAssistant, zodShape, load, HARNESS_NOTE, PINNED };
