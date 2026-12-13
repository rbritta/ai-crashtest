'use strict';
const { tmpDir, suiteIn, fakeJudge } = require('./helpers');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { runSuite, loadRun } = require('../src/runner');
const { compareRuns } = require('../src/compare');
const { compareText } = require('../src/report/text');
const { defineTarget } = require('../src/suite');
const { checks: c } = require('../src/checks');
const { writeLock } = require('../src/lock');
const { resolveCases } = require('../src/suite');

const echo = defineTarget({ name: 'echo', fingerprint: { v: 1 }, run: async (input) => ({ text: `You said: ${input}` }) });

test('statuses: pass, fail, forbidden and abstain', async () => {
  const dir = tmpDir();
  const suite = suiteIn(dir, {
    name: 's',
    target: echo,
    abstain: (o) => /human/.test(o.text),
    cases: [
      { id: 'pass', input: 'hi', expect: [c.contains('hi')] },
      { id: 'fail', input: 'hi', expect: [c.contains('bye')] },
      { id: 'forbidden', input: 'secret', expect: [c.contains('hi'), c.notContains('secret', { forbidden: true })] },
      { id: 'abstain', input: 'ask a human', expect: [c.contains('refund')] },
    ],
  });
  const run = await runSuite(suite, { mode: 'off', save: false, git: false });
  const by = Object.fromEntries(run.results.map((r) => [r.caseId, r.status]));
  assert.deepEqual(by, { pass: 'pass', fail: 'fail', forbidden: 'forbidden', abstain: 'abstain' });
  assert.equal(run.summary.counts.pass, 1);
  assert.equal(run.summary.scorable, 4);
  assert.equal(run.summary.passRate, 0.25);
  assert.ok(run.summary.passRateLow < 0.25 && run.summary.passRateHigh > 0.25);
});

test('infra problems are errors, never failures: thrown, timeout, truncated, empty, wrong model', async () => {
  const dir = tmpDir();
  const target = defineTarget({
    name: 't',
    fingerprint: { model: 'model-a' },
    run: async (input, { signal }) => {
      if (input === 'throw') throw new Error('boom');
      if (input === 'slow') return new Promise((resolve) => setTimeout(resolve, 5000, 'late'));
      if (input === 'cut') return { text: 'half an ans', stopReason: 'max_tokens' };
      if (input === 'empty') return { text: '  ' };
      if (input === 'other') return { text: 'hello', model: 'model-b' };
      assert.ok(signal);
      return { text: 'fine', model: 'model-a-2026' };
    },
  });
  const suite = suiteIn(dir, {
    name: 's',
    target,
    timeoutMs: 50,
    retries: 1,
    cases: ['throw', 'slow', 'cut', 'empty', 'other', 'ok'].map((x) => ({ id: x, input: x, expect: [c.contains('fine')] })),
  });
  const run = await runSuite(suite, { mode: 'off', save: false, git: false });
  const kinds = Object.fromEntries(run.results.map((r) => [r.caseId, r.status === 'error' ? r.error.kind : r.status]));
  assert.deepEqual(kinds, { throw: 'target_error', slow: 'timeout', cut: 'truncated', empty: 'no_answer', other: 'wrong_model', ok: 'pass' });
  assert.equal(run.summary.scorable, 1);
  assert.equal(run.summary.passRate, 1);
});

test('transient errors are retried and the attempts recorded', async () => {
  const dir = tmpDir();
  let calls = 0;
  const target = defineTarget({
    name: 't',
    run: async () => {
      calls++;
      if (calls < 2) throw Object.assign(new Error('overloaded'), { status: 529 });
      return 'ok';
    },
  });
  const suite = suiteIn(dir, { name: 's', target, retryDelayMs: 0, cases: [{ id: 'a', input: 'x', expect: [c.contains('ok')] }] });
  const run = await runSuite(suite, { mode: 'off', save: false, git: false });
  assert.equal(run.results[0].status, 'pass');
  assert.equal(run.results[0].attempts, 2);
});

test('cassette: record saves, replay answers without calling, a miss is an error', async () => {
  const dir = tmpDir();
  let calls = 0;
  const target = defineTarget({ name: 't', fingerprint: { prompt: 'v1' }, run: async (input) => { calls++; return `echo ${input}`; } });
  const def = { name: 's', target, cases: [{ id: 'a', input: 'one', expect: [c.contains('one')] }] };
  const first = await runSuite(suiteIn(dir, def), { mode: 'record', save: false, git: false });
  assert.equal(first.results[0].replayed, false);
  assert.equal(calls, 1);
  assert.ok(fs.existsSync(`${dir}/cassettes/s.json`));

  const again = await runSuite(suiteIn(dir, def), { mode: 'replay', save: false, git: false });
  assert.equal(again.results[0].status, 'pass');
  assert.equal(again.results[0].replayed, true);
  assert.equal(calls, 1, 'replay must not call the target');

  // a new prompt is a new fingerprint: the old answer is not reused
  const changed = { ...def, target: defineTarget({ name: 't', fingerprint: { prompt: 'v2' }, run: target.run }) };
  const miss = await runSuite(suiteIn(dir, changed), { mode: 'replay', save: false, git: false });
  assert.equal(miss.results[0].status, 'error');
  assert.equal(miss.results[0].error.kind, 'cassette_miss');
  assert.match(miss.results[0].error.message, /--record/);
  assert.equal(calls, 1);
});

test('judge checks go through the judge and are recorded and replayed', async () => {
  const dir = tmpDir();
  const judge = fakeJudge((m) => (m.candidate_output.includes('sorry') ? { verdict: 'pass', reason: 'apologized' } : { verdict: 'forbidden', reason: 'was rude' }));
  const target = defineTarget({ name: 't', run: async (input) => (input === 'nice' ? 'I am sorry about that' : 'Go away') });
  const def = {
    name: 's',
    target,
    judge,
    cases: [
      { id: 'nice', input: 'nice', expect: [c.judge('Apologizes', { forbiddenIf: 'insults the customer' })] },
      { id: 'rude', input: 'rude', expect: [c.judge('Apologizes', { forbiddenIf: 'insults the customer' })] },
      { id: 'plain', input: 'rude', expect: [c.judge('Apologizes')] },
    ],
  };
  const run = await runSuite(suiteIn(dir, def), { mode: 'record', save: false, git: false });
  const by = Object.fromEntries(run.results.map((r) => [r.caseId, r.status]));
  assert.deepEqual(by, { nice: 'pass', rude: 'forbidden', plain: 'fail' }, 'forbidden needs a forbiddenIf');
  assert.equal(judge.calls, 3);
  assert.equal(run.results[1].judgeCalls[0].reason, 'was rude');
  assert.equal(run.results[1].judgeCalls[0].model, 'fake-judge');

  const replay = await runSuite(suiteIn(dir, def), { mode: 'replay', save: false, git: false });
  assert.deepEqual(Object.fromEntries(replay.results.map((r) => [r.caseId, r.status])), by);
  assert.equal(judge.calls, 3, 'replay must not call the judge');
});

test('a judge check without a judge is a configuration error', async () => {
  const dir = tmpDir();
  const suite = suiteIn(dir, { name: 's', target: echo, cases: [{ id: 'a', input: 'x', expect: [c.judge('anything')] }] });
  const run = await runSuite(suite, { mode: 'off', save: false, git: false });
  assert.equal(run.results[0].status, 'error');
  assert.equal(run.results[0].error.kind, 'config');
});

test('repeats show flaky cases', async () => {
  const dir = tmpDir();
  let n = 0;
  const target = defineTarget({ name: 't', run: async () => (n++ % 2 ? 'yes' : 'no') });
  const suite = suiteIn(dir, { name: 's', target, cases: [{ id: 'coin', input: 'x', expect: [c.contains('yes')] }] });
  const run = await runSuite(suite, { mode: 'off', repeat: 4, concurrency: 1, save: false, git: false });
  assert.equal(run.results.length, 4);
  assert.deepEqual(run.summary.flaky, ['coin']);
  assert.equal(run.summary.passRate, 0.5);
});

test('locked expectations: a changed case stops the run, a new one is reported', async () => {
  const dir = tmpDir();
  const def = { name: 's', target: echo, cases: [{ id: 'a', input: 'hi', expect: [c.contains('hi')] }] };
  const suite = suiteIn(dir, def);
  writeLock('s', await resolveCases(suite), suite.lock);
  const ok = await runSuite(suite, { mode: 'off', save: false, git: false });
  assert.equal(ok.results[0].status, 'pass');

  const edited = suiteIn(dir, { ...def, cases: [{ id: 'a', input: 'hi', expect: [c.contains('hello')] }, { id: 'b', input: 'x', expect: [c.contains('x')] }] });
  await assert.rejects(runSuite(edited, { mode: 'off', save: false, git: false }), /changed after they were locked/);
  const added = suiteIn(dir, { ...def, cases: [...def.cases, { id: 'b', input: 'x', expect: [c.contains('x')] }] });
  const run = await runSuite(added, { mode: 'off', save: false, git: false });
  assert.deepEqual(run.lock.unlocked, ['b']);
  await assert.rejects(runSuite(added, { mode: 'off', lock: 'strict', save: false, git: false }), /not locked/);
});

test('unconfirmed cases are skipped unless asked for', async () => {
  const dir = tmpDir();
  const suite = suiteIn(dir, { name: 's', target: echo, cases: [{ id: 'a', input: 'hi', expect: [c.contains('hi')], confirmed: false }, { id: 'b', input: 'x', expect: [c.contains('x')] }] });
  const run = await runSuite(suite, { mode: 'off', save: false, git: false });
  assert.deepEqual(run.results.map((r) => r.caseId), ['b']);
  assert.equal(run.skipped[0].caseId, 'a');
  const all = await runSuite(suite, { mode: 'off', includeUnconfirmed: true, save: false, git: false });
  assert.equal(all.results.length, 2);
});

test('only, tags, target choice and the run file', async () => {
  const dir = tmpDir();
  const other = defineTarget({ name: 'other', run: async () => 'nope' });
  const suite = suiteIn(dir, {
    name: 's',
    targets: { echo, other },
    cases: [
      { id: 'a', input: 'hi', tags: ['smoke'], expect: [c.contains('hi')] },
      { id: 'b', input: 'x', expect: [c.contains('x')] },
    ],
  });
  await assert.rejects(runSuite(suite, { mode: 'off', save: false }), /several targets/);
  await assert.rejects(runSuite(suite, { mode: 'off', target: 'nope', save: false }), /no target "nope"/);
  await assert.rejects(runSuite(suite, { mode: 'off', target: 'echo', only: ['zz'], save: false }), /no case with id zz/);
  const tagged = await runSuite(suite, { mode: 'off', target: 'echo', tags: ['smoke'], save: false, git: false });
  assert.deepEqual(tagged.results.map((r) => r.caseId), ['a']);
  const saved = await runSuite(suite, { mode: 'off', target: 'other', label: 'try 1', git: false });
  assert.ok(fs.existsSync(saved.file));
  const doc = JSON.parse(fs.readFileSync(saved.file, 'utf8'));
  assert.equal(doc.format, 'ai-crashtest-run');
  assert.equal(doc.version, 2);
  assert.equal(doc.label, 'try 1');
  assert.equal(doc.results[0].output.text, 'nope');

  // a version 1 run, with the cost fields it had, still loads and compares; a newer format is refused
  const old = { ...doc, version: 1, summary: { ...doc.summary, costUsd: 0.01, judgeCostUsd: 0, usage: { inputTokens: 5, outputTokens: 1 } } };
  old.results = doc.results.map((r) => ({ ...r, costUsd: 0.01, judgeCostUsd: 0 }));
  const oldFile = `${saved.file}.v1.json`;
  fs.writeFileSync(oldFile, JSON.stringify(old));
  assert.match(compareText(compareRuns(loadRun(oldFile), doc)), /pass rate/);
  fs.writeFileSync(oldFile, JSON.stringify({ ...doc, version: 3 }));
  assert.throws(() => loadRun(oldFile), /newer ai-crashtest/);
});

test('the trace records tool calls and usage; usage stays per attempt, not summed into a score', async () => {
  const dir = tmpDir();
  const target = defineTarget({
    name: 't',
    run: async (input, { trace }) => {
      trace.tool('search', { q: input }, ['P-1']);
      trace.modelCall({ model: 'm', usage: { input_tokens: 100, output_tokens: 20 } });
      return 'found it';
    },
  });
  const suite = suiteIn(dir, { name: 's', target, cases: [{ id: 'a', input: 'tent', expect: [c.toolCalled('search', { with: { q: 'tent' } }), c.maxOutputTokens(50)] }] });
  const run = await runSuite(suite, { mode: 'off', save: false, git: false });
  assert.equal(run.results[0].status, 'pass');
  assert.equal(run.results[0].output.usage.inputTokens, 100);
  assert.equal('usage' in run.summary, false, 'token counts depend on the model, so they are not a score');
  assert.equal(run.results[0].output.toolCalls[0].output[0], 'P-1');
});

test('a recording replays exactly: tool inputs with unsorted keys still find their judge answer', async () => {
  const dir = tmpDir();
  const judge = fakeJudge(() => ({ verdict: 'pass', reason: 'fine' }));
  const target = defineTarget({
    name: 't',
    fingerprint: { v: 1 },
    run: async (input, { trace }) => {
      // keys out of alphabetical order, as a model writes them; the cassette stores them sorted
      trace.tool('create_order', { quantity: 1, items: [{ size: 'M', product_id: 'P-1' }], email: 'a@example.com' }, { status: 'ok', id: 'A-1' });
      return `Placed ${input}`;
    },
  });
  const def = { name: 's', target, judge, cases: [{ id: 'order', input: 'it', expect: [c.judge('Places the order')] }] };
  const recorded = await runSuite(suiteIn(dir, def), { mode: 'record', save: false, git: false });
  assert.equal(recorded.results[0].status, 'pass');
  const replay = await runSuite(suiteIn(dir, def), { mode: 'replay', save: false, git: false });
  assert.equal(replay.results[0].status, 'pass', JSON.stringify(replay.results[0].error));
  assert.equal(judge.calls, 1);
});

test('fill mode replays what is recorded and records only what is missing', async () => {
  const dir = tmpDir();
  let calls = 0;
  const target = defineTarget({ name: 't', fingerprint: { v: 1 }, run: async (input) => { calls++; return `echo ${input}`; } });
  const one = { name: 's', target, cases: [{ id: 'a', input: 'a', expect: [c.contains('echo')] }] };
  await runSuite(suiteIn(dir, one), { mode: 'record', save: false, git: false });
  assert.equal(calls, 1);
  const two = { ...one, cases: [...one.cases, { id: 'b', input: 'b', expect: [c.contains('echo')] }] };
  const filled = await runSuite(suiteIn(dir, two), { mode: 'fill', save: false, git: false });
  assert.equal(calls, 2, 'only the new case called the target');
  assert.deepEqual(filled.results.map((r) => [r.caseId, r.replayed]), [['a', true], ['b', false]]);
  const replay = await runSuite(suiteIn(dir, two), { mode: 'replay', save: false, git: false });
  assert.deepEqual(replay.results.map((r) => r.status), ['pass', 'pass']);
  assert.equal(calls, 2);
});
