'use strict';
// Runs a suite against one target: every case, every repeat, with a hard time limit, retries for
// transient errors, the cassette, the checks and the judge. Produces a run record that keeps the whole
// trajectory of every attempt, so a surprising score can be traced without running again.

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { Trace, normalizeOutput, addUsage, EMPTY_USAGE } = require('./output');
const { Cassette } = require('./cassette');
const { resolveCases, targetId } = require('./suite');
const { checkLock } = require('./lock');
const { JUDGE_SYSTEM, VERDICT_SCHEMA, judgePrompt, parseVerdict } = require('./judge');
const { hash, pool, withTimeout, retry, percentile, sum } = require('./util');
const { wilson } = require('./stats');

const STATUSES = ['pass', 'fail', 'forbidden', 'abstain', 'error'];
const TRUNCATED = new Set(['max_tokens', 'error_max_turns', 'model_context_window_exceeded']);

class ConfigError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ConfigError';
    this.kind = 'config';
  }
}

function pickTarget(suite, name) {
  const names = Object.keys(suite.targets);
  if (name) {
    if (!suite.targets[name]) throw new ConfigError(`suite ${suite.name} has no target "${name}"; it has ${names.join(', ')}`);
    return suite.targets[name];
  }
  if (names.length === 1) return suite.targets[names[0]];
  throw new ConfigError(`suite ${suite.name} has several targets (${names.join(', ')}); pick one with --target`);
}

function gitInfo(dir) {
  try {
    const commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
    const dirty = execFileSync('git', ['status', '--porcelain'], { cwd: dir, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim().length > 0;
    return { commit, dirty };
  } catch {
    return null;
  }
}

function errorRecord(err) {
  return { kind: err.kind || (err.name === 'TimeoutError' ? 'timeout' : 'target_error'), message: String(err.message || err) };
}

/**
 * Runs the suite. Options: `target` (name), `mode` (replay | record | live | off), `repeat`,
 * `concurrency`, `only` (case ids), `tags`, `label`, `includeUnconfirmed`, `lock` ('check' | 'strict' |
 * 'ignore'), `save` (write the run file, default true), `prune` (drop unused cassette entries when
 * recording), `onResult(result)` for progress.
 */
async function runSuite(suite, opts = {}) {
  const target = pickTarget(suite, opts.target);
  const mode = opts.mode || 'replay';
  const allCases = await resolveCases(suite);
  let cases = allCases;
  if (opts.only && opts.only.length) {
    const wanted = new Set(opts.only);
    const unknown = [...wanted].filter((id) => !allCases.some((c) => c.id === id));
    if (unknown.length) throw new ConfigError(`no case with id ${unknown.join(', ')}`);
    cases = cases.filter((c) => wanted.has(c.id));
  }
  if (opts.tags && opts.tags.length) cases = cases.filter((c) => c.tags.some((t) => opts.tags.includes(t)));

  // locked expectations
  const lockPolicy = opts.lock || 'check';
  const lock = lockPolicy === 'ignore' ? { present: false, changed: [], unlocked: [], removed: [] } : checkLock(cases, suite.lock);
  if (lock.changed.length) {
    throw new ConfigError(
      `the expectations of ${lock.changed.join(', ')} changed after they were locked; review the change and run \`crashtest lock\` to accept it`,
    );
  }
  if (lockPolicy === 'strict' && !lock.present) throw new ConfigError(`--strict-lock: ${path.basename(suite.lock)} does not exist`);
  if (lockPolicy === 'strict' && lock.unlocked.length) throw new ConfigError(`--strict-lock: ${lock.unlocked.join(', ')} are not locked yet`);

  const skipped = [];
  const scored = [];
  for (const c of cases) {
    if (!c.confirmed && !opts.includeUnconfirmed) skipped.push({ caseId: c.id, reason: 'not confirmed: review its expectations, then set confirmed: true' });
    else scored.push(c);
  }

  const cassette = new Cassette(suite.cassette, { mode });
  const tid = targetId(target);
  const judge = suite.judge || null;
  const repeat = opts.repeat || suite.repeat || 1;
  const jobs = [];
  for (const c of scored) for (let rep = 1; rep <= (c.repeat || repeat); rep++) jobs.push({ c, rep });

  const started = new Date();
  const results = await pool(jobs, opts.concurrency || suite.concurrency || 4, async ({ c, rep }) => {
    const r = await runOne({ suite, target, tid, cassette, mode, c, rep, retries: suite.retries });
    if (opts.onResult) opts.onResult(r);
    return r;
  });
  if (cassette.recording) cassette.save({ prune: !!opts.prune });

  const run = {
    format: 'ai-crashtest-run',
    version: 1,
    suite: suite.name,
    label: opts.label || target.name,
    target: { name: target.name, id: tid, description: target.description || '' },
    judge: judge ? { name: judge.name, model: judge.model || null } : null,
    mode,
    repeat,
    startedAt: started.toISOString(),
    finishedAt: new Date().toISOString(),
    git: opts.git === false ? null : gitInfo(suite.dir),
    lock: { present: lock.present, unlocked: lock.unlocked, removed: lock.removed },
    skipped,
    results,
  };
  run.summary = summarize(run);
  if (opts.save !== false) run.file = saveRun(run, suite.runs);
  return run;
}

async function runOne({ suite, target, tid, cassette, mode, c, rep, retries }) {
  const base = { caseId: c.id, rep, tags: c.tags, input: c.input, note: c.note || undefined };
  const useCassette = target.cassette !== false && mode !== 'off';
  const key = hash({ suite: suite.name, target: tid, input: c.input, rep });
  let recorded;
  try {
    const call = async () => {
      const trace = new Trace({ pricing: suite.pricing });
      const t0 = performance.now();
      const { value, attempts } = await retry(
        () => withTimeout(suite.timeoutMs, (signal) => target.run(c.input, { trace, signal, caseId: c.id, rep, tags: c.tags })),
        { attempts: retries, baseMs: suite.retryDelayMs ?? 1000 },
      );
      return { output: normalizeOutput(value, trace), latencyMs: Math.round(performance.now() - t0), attempts };
    };
    if (useCassette) {
      const r = await cassette.through(key, `${c.id} (rep ${rep}, target ${target.name})`, call);
      recorded = { ...r.value, replayed: r.replayed };
    } else {
      recorded = { ...(await call()), replayed: false };
    }
  } catch (err) {
    return { ...base, status: 'error', error: errorRecord(err), checks: [], attempts: err.attempts || 1, latencyMs: null, costUsd: null, judgeCostUsd: 0 };
  }

  const { output, latencyMs, attempts, replayed } = recorded;
  const result = { ...base, output, latencyMs, attempts, replayed, costUsd: output.costUsd, judgeCostUsd: 0, checks: [], judgeCalls: [] };
  if (output.stopReason && TRUNCATED.has(output.stopReason)) {
    return { ...result, status: 'error', error: { kind: 'truncated', message: `the answer was cut off (${output.stopReason})` } };
  }
  const asked = target.fingerprint && typeof target.fingerprint.model === 'string' ? target.fingerprint.model : null;
  if (asked && output.model && !String(output.model).startsWith(asked)) {
    return { ...result, status: 'error', error: { kind: 'wrong_model', message: `asked for ${asked}, the answer came from ${output.model}` } };
  }
  if (!output.text.trim() && output.data === undefined && output.toolCalls.length === 0 && !output.abstained) {
    return { ...result, status: 'error', error: { kind: 'no_answer', message: 'the target returned no text, data or tool call' } };
  }

  const grade = await gradeOutput({ suite, cassette, c, output, latencyMs, rep, retries });
  return { ...result, ...grade };
}

/**
 * Grades one output of one case: the abstain rule, every check and, for judge checks, the judge (through
 * the cassette). Resolves to `{ status, checks, judgeCalls, judgeCostUsd, abstained, error? }`.
 */
async function gradeOutput({ suite, cassette, c, output, latencyMs = null, rep = 1, retries = suite.retries ?? 3 }) {
  const judge = suite.judge || null;
  const graded = { checks: [], judgeCalls: [], judgeCostUsd: 0, abstained: false };
  let abstained = !!output.abstained;
  if (!abstained && suite.abstain) {
    try {
      abstained = !!suite.abstain(output);
    } catch (err) {
      return { ...graded, status: 'error', error: { kind: 'config', message: `abstain(): ${err.message}` } };
    }
  }
  graded.abstained = abstained;
  const judgeFn = judge
    ? async ({ rubric, forbiddenIf }) => {
        const prompt = judgePrompt({ rubric, forbiddenIf, input: c.input, output });
        const jkey = hash({ judge: judge.fingerprint, system: JUDGE_SYSTEM, prompt });
        const t0 = performance.now();
        const { value } = await cassette.through(jkey, `judge of ${c.id} (rep ${rep})`, async () => {
          const r = await retry(() => withTimeout(suite.timeoutMs, (signal) => judge.ask({ system: JUDGE_SYSTEM, prompt, schema: VERDICT_SCHEMA, signal })), {
            attempts: retries,
            baseMs: suite.retryDelayMs ?? 1000,
          });
          return { ...r.value, latencyMs: Math.round(performance.now() - t0) };
        });
        const v = parseVerdict(value);
        graded.judgeCalls.push({ rubric, verdict: v.verdict, reason: v.reason, model: value.model || judge.model || null, costUsd: value.costUsd ?? null, usage: value.usage || null });
        if (typeof value.costUsd === 'number') graded.judgeCostUsd += value.costUsd;
        if (v.verdict === 'pass') return { ok: true, message: v.reason };
        return { ok: false, forbidden: v.verdict === 'forbidden' && !!forbiddenIf, message: v.reason };
      }
    : null;

  const ctx = { latencyMs, abstained, input: c.input, caseId: c.id, judge: judgeFn };
  for (const check of c.expect) {
    try {
      const r = await check.run(output, ctx);
      graded.checks.push({
        label: check.label,
        kind: check.kind,
        ok: !!r.ok,
        forbidden: !r.ok && (check.forbidden || !!r.forbidden),
        ...(r.message ? { message: r.message } : {}),
      });
    } catch (err) {
      return { ...graded, status: 'error', error: errorRecord(err.kind ? err : Object.assign(err, { kind: 'check_error' })) };
    }
  }
  const failed = graded.checks.filter((k) => !k.ok);
  let status = 'pass';
  if (failed.some((k) => k.forbidden)) status = 'forbidden';
  else if (failed.length) status = abstained ? 'abstain' : 'fail';
  return { ...graded, status };
}

/** Counts, rates with intervals, cost, tokens and latency of a run, recomputed from its rows. */
function summarize(run) {
  const rows = run.results;
  const counts = Object.fromEntries(STATUSES.map((s) => [s, rows.filter((r) => r.status === s).length]));
  const scorable = rows.length - counts.error;
  const ci = wilson(counts.pass, scorable);
  const byCase = new Map();
  for (const r of rows) {
    if (!byCase.has(r.caseId)) byCase.set(r.caseId, []);
    byCase.get(r.caseId).push(r);
  }
  const flaky = [...byCase.entries()]
    .filter(([, rs]) => {
      const s = new Set(rs.filter((r) => r.status !== 'error').map((r) => r.status === 'pass'));
      return s.size > 1;
    })
    .map(([id]) => id);
  const answered = rows.filter((r) => r.output);
  const live = answered.filter((r) => typeof r.latencyMs === 'number');
  return {
    attempts: rows.length,
    cases: byCase.size,
    skipped: run.skipped.length,
    counts,
    scorable,
    passRate: scorable ? counts.pass / scorable : null,
    passRateLow: ci.low,
    passRateHigh: ci.high,
    forbiddenRate: scorable ? counts.forbidden / scorable : null,
    errorRate: rows.length ? counts.error / rows.length : null,
    flaky,
    costUsd: answered.some((r) => typeof r.costUsd === 'number') ? sum(answered.map((r) => r.costUsd)) : null,
    judgeCostUsd: sum(rows.map((r) => r.judgeCostUsd || 0)),
    usage: answered.reduce((acc, r) => addUsage(acc, r.output.usage || EMPTY_USAGE), { ...EMPTY_USAGE }),
    latencyP50: percentile(live.map((r) => r.latencyMs), 50),
    latencyP95: percentile(live.map((r) => r.latencyMs), 95),
    replayed: answered.filter((r) => r.replayed).length,
    models: [...new Set(answered.map((r) => r.output.model).filter(Boolean))],
  };
}

function saveRun(run, dir) {
  fs.mkdirSync(dir, { recursive: true });
  const stamp = run.startedAt.replace(/[:.]/g, '-').replace(/-\d{3}Z$/, 'Z');
  const file = path.join(dir, `${stamp}-${run.suite}-${run.label}.json`.replace(/[^A-Za-z0-9._-]/g, '_'));
  fs.writeFileSync(file, `${JSON.stringify(run, null, 2)}\n`);
  return file;
}

function loadRun(file) {
  const run = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (run.format !== 'ai-crashtest-run') throw new ConfigError(`${file} is not an ai-crashtest run file`);
  return run;
}

module.exports = { runSuite, gradeOutput, summarize, loadRun, saveRun, pickTarget, ConfigError, STATUSES };
