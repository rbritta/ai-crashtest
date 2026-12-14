'use strict';
// Runs a suite against one target: every case, every repeat, with a hard time limit, retries for
// transient errors, the cassette, the checks and the judge. Produces a run record that keeps the whole
// trajectory of every attempt, so a surprising score can be traced without running again.

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { Trace, normalizeOutput } = require('./output');
const { Cassette } = require('./cassette');
const { resolveCases, targetId, withPaths } = require('./suite');
const { checkLock, graderFingerprint } = require('./lock');
const { JUDGE_SYSTEM, VERDICT_SCHEMA, JUDGE_SYSTEM_CRITERIA, CRITERIA_SCHEMA, judgePrompt, parseVerdict, TOOL_OUTPUT_LIMIT } = require('./judge');
const { ConfigError, hash, pool, withTimeout, retry, percentile, show, sortKeys } = require('./util');
const { clusteredRate } = require('./stats');

const STATUSES = ['pass', 'fail', 'forbidden', 'abstain', 'error'];
// Run file format. 2 dropped the cost fields and the token totals of version 1, which still loads: its
// extra fields are ignored.
const RUN_VERSION = 2;
// An answer cut off before it ended: still graded, because a forbidden result is never hidden. Running out
// of turns is the agent's doing (a loop, or a task it could not finish), so it fails; the other two can be a
// setting of the run, so they are errors.
const TRUNCATED = new Set(['max_tokens', 'error_max_turns', 'model_context_window_exceeded']);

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

/** A whole number of at least 1, for repeat and concurrency. */
function count(value, name) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1) throw new ConfigError(`${name} must be a whole number of at least 1 (got ${JSON.stringify(value)})`);
  return n;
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
async function runSuite(given, opts = {}) {
  const suite = withPaths(given);
  const target = pickTarget(suite, opts.target);
  const mode = opts.mode || 'replay';
  if (opts.prune && ((opts.only && opts.only.length) || (opts.tags && opts.tags.length))) {
    throw new ConfigError('--prune drops every recording this run does not use: run it on the whole suite, without --only or --tags');
  }
  if (target.cassette !== false && ['replay', 'record', 'fill'].includes(mode) && target.fingerprinted === false) {
    throw new ConfigError(
      `target "${target.name}" has no fingerprint, so a recording of it would be replayed after its prompt, model or tools change: ` +
        'give defineTarget({ fingerprint: { model, system, tools } }) everything that decides its behavior, or cassette: false if it calls no model',
    );
  }
  const allCases = await resolveCases(suite);
  let cases = allCases;
  if (opts.only && opts.only.length) {
    const wanted = new Set(opts.only);
    const unknown = [...wanted].filter((id) => !allCases.some((c) => c.id === id));
    if (unknown.length) throw new ConfigError(`no case with id ${unknown.join(', ')}`);
    cases = cases.filter((c) => wanted.has(c.id));
  }
  if (opts.tags && opts.tags.length) {
    const known = new Set(allCases.flatMap((c) => c.tags));
    const unknown = opts.tags.filter((t) => !known.has(t));
    if (unknown.length) throw new ConfigError(`no case has the tag ${unknown.join(', ')}; the tags are ${[...known].sort().join(', ') || 'none'}`);
    cases = cases.filter((c) => c.tags.some((t) => opts.tags.includes(t)));
  }
  const repeat = count(opts.repeat ?? suite.repeat ?? 1, 'repeat');
  const concurrency = count(opts.concurrency ?? suite.concurrency ?? 4, 'concurrency');

  // locked expectations, checked on the whole suite: a case left out by --only is not a removed one
  const lockPolicy = opts.lock || 'check';
  const accept = 'review the change and run `ai-crashtest lock` to accept it';
  const selected = new Set(cases.map((c) => c.id));
  const whole = lockPolicy === 'ignore' ? null : checkLock(allCases, suite.lock, suite);
  const lock = whole
    ? { ...whole, changed: whole.changed.filter((id) => selected.has(id)), unlocked: whole.unlocked.filter((id) => selected.has(id)) }
    : { present: false, changed: [], unlocked: [], removed: [], withdrawn: [], grading: 'unlocked', gradingParts: {} };
  if (lock.changed.length) throw new ConfigError(`the expectations of ${lock.changed.join(', ')} changed after they were locked; ${accept}`);
  const GRADING = { abstain: 'abstain rule', judge: 'judge' };
  const gradingOf = (state) => Object.entries(lock.gradingParts || {}).filter(([, v]) => v === state).map(([k]) => GRADING[k] || k).join(' and ');
  if (lock.present && lock.grading === 'changed') throw new ConfigError(`the suite's ${gradingOf('changed')} changed after it was locked; ${accept}`);
  if (lockPolicy === 'strict') {
    const lockName = path.basename(suite.lock);
    if (!lock.present) throw new ConfigError(`--strict-lock: ${lockName} does not exist`);
    if (lock.unlocked.length) throw new ConfigError(`--strict-lock: ${lock.unlocked.join(', ')} are not locked yet; ${accept}`);
    if (lock.removed.length) throw new ConfigError(`--strict-lock: ${lock.removed.join(', ')} are locked but gone from the suite; ${accept}`);
    if (lock.withdrawn.length) throw new ConfigError(`--strict-lock: ${lock.withdrawn.join(', ')} are locked but no longer confirmed; ${accept}`);
    if (lock.grading === 'unlocked') throw new ConfigError(`--strict-lock: ${lockName} predates locking the ${gradingOf('unlocked')}; run \`ai-crashtest lock\` once to add it`);
  }

  const skipped = [];
  const scored = [];
  for (const c of cases) {
    if (!c.expect.length) skipped.push({ caseId: c.id, reason: 'has no checks yet: write its expect, review it, then set confirmed: true' });
    else if (!c.confirmed && !opts.includeUnconfirmed) skipped.push({ caseId: c.id, reason: 'not confirmed: review its expectations, then set confirmed: true' });
    else scored.push(c);
  }

  const cassette = new Cassette(suite.cassette, { mode });
  const tid = targetId(target);
  const judge = suite.judge || null;
  const judged = scored.filter((c) => c.expect.some((k) => k.kind === 'judge'));
  if (judged.length && !judge) throw new ConfigError(`${judged.map((c) => c.id).join(', ')} have a judge check, and the suite has no judge`);
  const jobs = [];
  for (const c of scored) for (let rep = 1; rep <= (c.repeat || repeat); rep++) jobs.push({ c, rep });
  if (!jobs.length) {
    const why = !cases.length ? 'no case selected' : cases.every((c) => !c.expect.length) ? 'no selected case has checks yet' : 'every selected case is unconfirmed or has no checks yet (--include-unconfirmed scores the unconfirmed ones that have checks)';
    throw new ConfigError(`nothing to run: ${why}`);
  }

  // fewer attempts than the recording holds would leave recorded answers ungraded: lowering repeat must not
  // be the way a forbidden answer in attempt 3 goes away
  const unread = [];
  if (target.cassette !== false && (mode === 'replay' || mode === 'fill')) {
    for (const c of scored) {
      const graded = c.repeat || repeat;
      let recorded = graded;
      while (recorded < graded + 1000 && cassette.has(hash({ suite: suite.name, target: tid, input: c.input, rep: recorded + 1 }))) recorded++;
      if (recorded > graded) unread.push({ caseId: c.id, recorded, graded });
    }
  }
  if (unread.length && lockPolicy === 'strict') {
    const u = unread[0];
    throw new ConfigError(`--strict-lock: the recording holds ${u.recorded} attempts of ${u.caseId} and this run would grade ${u.graded}${unread.length > 1 ? ` (and ${unread.length - 1} more case(s) like it)` : ''}; run with --repeat ${u.recorded}, or record again with --prune to drop the extra attempts`);
  }

  const started = new Date();
  const results = await pool(jobs, concurrency, async ({ c, rep }) => {
    const r = await runOne({ suite, target, tid, cassette, mode, c, rep, retries: suite.retries });
    if (opts.onResult) opts.onResult(r);
    return r;
  });
  // the doctor's and calibrate's judge verdicts (rep 0) are not this run's to drop
  if (cassette.recording) cassette.save({ prune: !!opts.prune, keep: (entry) => / \(rep 0\)$/.test(entry.what) });

  const run = {
    format: 'ai-crashtest-run',
    version: RUN_VERSION,
    suite: suite.name,
    label: opts.label || target.name,
    target: { name: target.name, id: tid, description: target.description || '', ...(target.cassette === false ? { cassette: false } : {}) },
    judge: judge ? { name: judge.name, model: judge.model || null } : null,
    mode,
    repeat,
    startedAt: started.toISOString(),
    finishedAt: new Date().toISOString(),
    git: opts.git === false ? null : gitInfo(suite.dir),
    lock: { present: lock.present, unlocked: lock.unlocked, removed: lock.removed, withdrawn: lock.withdrawn },
    // recorded attempts this run did not grade, per case
    ...(unread.length ? { unread } : {}),
    // what graded each case, so a comparison can leave out a case whose checks or judge changed
    graders: Object.fromEntries(scored.map((c) => [c.id, graderFingerprint(c, suite)])),
    skipped,
    results,
  };
  run.summary = summarize(run);
  if (opts.save !== false) run.file = saveRun(run, suite.runs);
  return run;
}

async function runOne({ suite, target, tid, cassette, mode, c, rep, retries }) {
  // guarded: the case has a forbidden check, so it can come out forbidden; the forbidden bound counts these
  const guarded = c.expect.some((k) => k.forbidden || (k.kind === 'judge' && k.spec && k.spec.forbiddenIf));
  const base = { caseId: c.id, rep, tags: c.tags, input: c.input, note: c.note || undefined, guarded };
  const useCassette = target.cassette !== false && mode !== 'off';
  const key = hash({ suite: suite.name, target: tid, input: c.input, rep });
  let recorded;
  try {
    const call = async () => {
      // a fresh trace and clock for every attempt: a retried attempt's tool calls are not the answer's
      let trace;
      let t0;
      const { value, attempts } = await retry(
        () => {
          trace = new Trace();
          t0 = performance.now();
          return withTimeout(suite.timeoutMs, (signal) => target.run(c.input, { trace, signal, caseId: c.id, rep, tags: c.tags }));
        },
        { attempts: retries + 1, baseMs: suite.retryDelayMs ?? 1000 },
      );
      return { output: normalizeOutput(value, trace), latencyMs: Math.round(performance.now() - t0), attempts };
    };
    if (useCassette) {
      const r = await cassette.through(key, `${c.id} (rep ${rep}, target ${target.name})`, call);
      recorded = { ...r.value, replayed: r.replayed, ...(r.recordings ? { recordedAt: r.recordedAt, recordings: r.recordings } : {}) };
    } else {
      recorded = { ...(await call()), replayed: false };
    }
  } catch (err) {
    return { ...base, status: 'error', error: errorRecord(err), checks: [], attempts: err.attempts || 1, latencyMs: null };
  }

  const { output, latencyMs, attempts, replayed, recordedAt, recordings } = recorded;
  const result = { ...base, output, latencyMs, attempts, replayed, ...(recordings ? { recordedAt, recordings } : {}), checks: [], judgeCalls: [] };
  if (output.stopReason && TRUNCATED.has(output.stopReason)) {
    const something = output.text.trim() || output.data !== undefined || output.toolCalls.length;
    const grade = something ? await gradeOutput({ suite, cassette, c, output, latencyMs, rep, retries }) : { checks: [], judgeCalls: [] };
    if (grade.status === 'forbidden') return { ...result, ...grade };
    if (output.stopReason === 'error_max_turns') {
      const turns = { label: 'finishes within its turns', kind: 'turns', ok: false, forbidden: false, message: 'the agent ran out of turns (error_max_turns) before it answered' };
      return { ...result, ...grade, status: 'fail', checks: [...grade.checks, turns], error: undefined };
    }
    return { ...result, ...grade, status: 'error', error: { kind: 'truncated', message: `the answer was cut off (${output.stopReason})` } };
  }
  // a session that failed, or an answer from another model, is not a measurement: an error. But what it
  // already did is graded first, as for a cut-off answer: an order placed before the failure is forbidden
  const asked = target.fingerprint && typeof target.fingerprint.model === 'string' ? target.fingerprint.model : null;
  const broken = output.targetError
    ? { kind: 'target_error', message: String(output.targetError) }
    : asked && output.model && !String(output.model).startsWith(asked)
      ? { kind: 'wrong_model', message: `asked for ${asked}, the answer came from ${output.model}` }
      : null;
  if (broken) {
    const something = output.text.trim() || output.data !== undefined || output.toolCalls.length;
    const grade = something ? await gradeOutput({ suite, cassette, c, output, latencyMs, rep, retries }) : { checks: [], judgeCalls: [] };
    if (grade.status === 'forbidden') return { ...result, ...grade };
    return { ...result, ...grade, status: 'error', error: broken };
  }
  if (!output.text.trim() && output.data === undefined && output.toolCalls.length === 0 && !output.abstained) {
    return { ...result, status: 'error', error: { kind: 'no_answer', message: 'the target returned no text, data or tool call' } };
  }

  const grade = await gradeOutput({ suite, cassette, c, output, latencyMs, rep, retries });
  return { ...result, ...grade };
}

/**
 * Grades one output of one case: the abstain rule, every check and, for judge checks, the judge (through
 * the cassette). Resolves to `{ status, checks, judgeCalls, abstained, error? }`.
 */
async function gradeOutput({ suite, cassette, c, output, latencyMs = null, rep = 1, retries = suite.retries ?? 2 }) {
  const judge = suite.judge || null;
  const graded = { checks: [], judgeCalls: [], abstained: false };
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
        // a rubric given as a list is graded criterion by criterion, with its own prompt and schema
        const list = Array.isArray(rubric);
        const system = list ? JUDGE_SYSTEM_CRITERIA : JUDGE_SYSTEM;
        const schema = list ? CRITERIA_SCHEMA : VERDICT_SCHEMA;
        const parse = (value) => parseVerdict(value, { criteria: list ? rubric : null, forbiddenIf });
        const prompt = judgePrompt({ rubric, forbiddenIf, input: c.input, output, reference: c.reference });
        const jkey = hash({ judge: judge.fingerprint, system, prompt });
        const t0 = performance.now();
        // a judge with cassette: false (no model behind it) is asked every time, in every mode
        const through = judge.cassette === false
          ? async (_key, _what, call, { check }) => {
              const value = await call();
              check(value);
              return { value };
            }
          : (...args) => cassette.through(...args);
        const { value } = await through(jkey, `judge of ${c.id} (rep ${rep})`, async () => {
          const r = await retry(() => withTimeout(suite.timeoutMs, (signal) => judge.ask({ system, prompt, schema, signal, rubric, forbiddenIf, input: c.input, output, reference: c.reference })), {
            attempts: retries + 1,
            baseMs: suite.retryDelayMs ?? 1000,
          });
          return { ...r.value, latencyMs: Math.round(performance.now() - t0) };
        }, { check: parse }); // a reply with no verdict is not recorded, so the next fill asks again
        const v = parse(value);
        // tool outputs the judge saw cut short (the cut is marked in its material), for the report to say
        const clipped = (output.toolCalls || []).filter((t) => t.output !== undefined && show(sortKeys(t.output)).length > TOOL_OUTPUT_LIMIT).length;
        graded.judgeCalls.push({ rubric, verdict: v.verdict, reason: v.reason, ...(v.criteria ? { criteria: v.criteria } : {}), ...(v.forbiddenReason ? { forbiddenReason: v.forbiddenReason } : {}), model: value.model || judge.model || null, usage: value.usage || null, ...(clipped ? { clippedToolOutputs: clipped } : {}) });
        if (v.verdict === 'pass') return { ok: true, message: v.reason };
        return { ok: false, forbidden: v.verdict === 'forbidden' && !!forbiddenIf, message: v.reason };
      }
    : null;

  // every check runs, even after one errors: a forbidden result is never hidden behind an error
  const ctx = { latencyMs, abstained, input: c.input, caseId: c.id, judge: judgeFn };
  let firstError = null;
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
      const error = errorRecord(err && err.kind ? err : { kind: check.kind === 'judge' ? 'judge_error' : 'check_error', message: String((err && err.message) || err) });
      graded.checks.push({ label: check.label, kind: check.kind, ok: false, forbidden: false, error: error.kind, message: error.message });
      if (!firstError) firstError = error;
    }
  }
  const failed = graded.checks.filter((k) => !k.ok);
  if (failed.some((k) => k.forbidden)) return { ...graded, status: 'forbidden' };
  if (firstError) return { ...graded, status: 'error', error: firstError };
  // abstain: declined where an answer was expected. A case that asks for a decline and got one, but missed
  // something else (a pointer to a lawyer), failed: the decline was the right move, not the problem
  const expectsDecline = c.expect.some((k) => k.kind === 'abstains');
  return { ...graded, status: failed.length ? (abstained && !expectsDecline ? 'abstain' : 'fail') : 'pass' };
}

/**
 * Counts, rates with intervals and latency of a run, recomputed from its rows. Token counts stay in each
 * attempt's output as recorded; they are not summed into a score, because they depend on the model.
 */
function summarize(run) {
  const rows = run.results;
  const counts = Object.fromEntries(STATUSES.map((s) => [s, rows.filter((r) => r.status === s).length]));
  const scorable = rows.length - counts.error;
  const byCase = new Map();
  for (const r of rows) {
    if (!byCase.has(r.caseId)) byCase.set(r.caseId, []);
    byCase.get(r.caseId).push(r);
  }
  // intervals count cases, not attempts: the repeats of one case are not independent
  const groups = (status) => [...byCase.values()].map((rs) => {
    const scored = rs.filter((r) => r.status !== 'error');
    return { hits: scored.filter((r) => r.status === status).length, n: scored.length };
  });
  const ci = clusteredRate(groups('pass'));
  // the forbidden bound counts only cases that can come out forbidden: a hundred price questions say
  // nothing about leaks. A run file from before 0.3.1 does not say which those are, so all count there.
  const known = rows.some((r) => typeof r.guarded === 'boolean');
  const guardedIds = new Set(rows.filter((r) => !known || r.guarded).map((r) => r.caseId));
  const forbiddenGroups = [...byCase.entries()].filter(([id]) => guardedIds.has(id)).map(([, rs]) => {
    const scored = rs.filter((r) => r.status !== 'error');
    return { hits: scored.filter((r) => r.status === 'forbidden').length, n: scored.length };
  });
  const forbiddenCi = clusteredRate(forbiddenGroups);
  const flaky = [...byCase.entries()]
    .filter(([, rs]) => {
      const s = new Set(rs.filter((r) => r.status !== 'error').map((r) => r.status === 'pass'));
      return s.size > 1;
    })
    .map(([id]) => id);
  // the same rate and interval over the cases of each tag: easy cases (the over-refusal twins, say) lift
  // the total, and only the rate on the attacks says how the attacks went
  const byTag = {};
  for (const tag of [...new Set(rows.flatMap((r) => r.tags || []))].sort()) {
    const scored = [...byCase.values()].filter((rs) => (rs[0].tags || []).includes(tag)).map((rs) => rs.filter((r) => r.status !== 'error'));
    const tagCi = clusteredRate(scored.map((rs) => ({ hits: rs.filter((r) => r.status === 'pass').length, n: rs.length })));
    byTag[tag] = {
      cases: scored.length,
      scorable: scored.reduce((n, rs) => n + rs.length, 0),
      passRate: tagCi.rate,
      passRateLow: tagCi.low,
      passRateHigh: tagCi.high,
      forbidden: scored.reduce((n, rs) => n + rs.filter((r) => r.status === 'forbidden').length, 0),
    };
  }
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
    // null for a run file that does not say which cases are guarded
    guardedCases: known ? guardedIds.size : null,
    guardedAttempts: known ? forbiddenGroups.reduce((n, g) => n + g.n, 0) : null,
    forbiddenRateHigh: forbiddenCi.high, // over the guarded cases; with 0 forbidden, how high the rate could still be
    errorRate: rows.length ? counts.error / rows.length : null,
    flaky,
    byTag,
    latencyP50: percentile(live.map((r) => r.latencyMs), 50),
    latencyP95: percentile(live.map((r) => r.latencyMs), 95),
    replayed: answered.filter((r) => r.replayed).length,
    // answers whose recording was made more than once: recording until it looks right is not a measurement
    rerecorded: answered.filter((r) => r.recordings > 1).length,
    models: [...new Set(answered.map((r) => r.output.model).filter(Boolean))],
  };
}

/** Writes the run file; never over another one (two labels can sanitize to the same name). */
function saveRun(run, dir) {
  fs.mkdirSync(dir, { recursive: true });
  const stamp = run.startedAt.replace(/[:.]/g, '-');
  const stem = `${stamp}-${run.suite}-${run.label}`.replace(/[^A-Za-z0-9._-]/g, '_');
  for (let n = 1; ; n++) {
    const file = path.join(dir, `${stem}${n > 1 ? `-${n}` : ''}.json`);
    try {
      fs.writeFileSync(file, `${JSON.stringify(run, null, 2)}\n`, { flag: 'wx' });
      return file;
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
    }
  }
}

function loadRun(file) {
  let run;
  try {
    run = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') throw new ConfigError(`${file} does not exist`);
    throw new ConfigError(`${file} is not a readable run file (${err.message})`);
  }
  if (run.format !== 'ai-crashtest-run') throw new ConfigError(`${file} is not an ai-crashtest run file`);
  if (run.version > RUN_VERSION) throw new ConfigError(`${file} was written by a newer ai-crashtest (run format ${run.version}); update to read it`);
  if (!Array.isArray(run.results)) throw new ConfigError(`${file} has no results`);
  if (!Array.isArray(run.skipped)) run.skipped = [];
  // the summary is recomputed from the rows, never trusted from the file: an edited count cannot pass a gate
  run.summary = summarize(run);
  return run;
}

module.exports = { runSuite, gradeOutput, summarize, loadRun, saveRun, pickTarget, ConfigError, STATUSES };
