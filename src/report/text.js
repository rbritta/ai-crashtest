'use strict';
// The terminal report.

const { pct, signedPct, ms, signedMs, interval, forbiddenLine, labels, detectable, sharedRates, evidenceNote, why, byStatus, tagsOf, tagRate } = require('./common');
const { TOOL_OUTPUT_LIMIT } = require('../judge');
const { oneLine } = require('../util');

function painter(color) {
  const wrap = (code) => (s) => (color ? `\u001b[${code}m${s}\u001b[0m` : String(s));
  return { red: wrap('31'), green: wrap('32'), yellow: wrap('33'), magenta: wrap('35'), dim: wrap('2'), bold: wrap('1') };
}

const STATUS_COLOR = { pass: 'green', fail: 'yellow', forbidden: 'magenta', abstain: 'dim', error: 'red' };

function runText(run, { color = false, gate } = {}) {
  const p = painter(color);
  const s = run.summary;
  const lines = [];
  const replay = s.replayed ? ` · replayed ${s.replayed}/${s.attempts}` : '';
  const direct = run.target && run.target.cassette === false && run.mode !== 'off' ? ', target called directly' : '';
  lines.push(p.bold(`ai-crashtest · ${run.suite} · ${run.label}`) + p.dim(` (${run.mode}${direct}${replay})`));
  const counts = ['pass', 'fail', 'forbidden', 'abstain', 'error'].map((k) => p[STATUS_COLOR[k]](`${k} ${s.counts[k]}`)).join('  ');
  lines.push(`  ${counts}   ${p.dim(`${s.attempts} attempts, ${s.cases} cases${s.skipped ? `, ${s.skipped} skipped` : ''}`)}`);
  lines.push(`  pass rate ${p.bold(pct(s.passRate))}  ${p.dim(interval(s))}`);
  if (s.scorable) lines.push(`  forbidden ${p.dim(forbiddenLine(s))}`);
  lines.push(`  latency p50 ${ms(s.latencyP50)} p95 ${ms(s.latencyP95)}${s.replayed ? p.dim(' (as recorded)') : ''}`);
  const tags = tagsOf(s);
  if (tags.length > 1) {
    lines.push(p.dim('  by tag: pass rate, 95% CI'));
    const width = Math.max(...tags.map((t) => `${t.tag} (${t.cases})`.length));
    for (const { tag, cases } of tags) {
      const f = s.byTag[tag].forbidden;
      lines.push(`    ${`${tag} (${cases})`.padEnd(width)}  ${tagRate(s, tag)}${f ? p.magenta(`  ${f} forbidden`) : ''}`);
    }
  }
  if (s.flaky.length) lines.push(p.yellow(`  flaky (passed in some repeats only): ${s.flaky.join(', ')}`));
  if (s.rerecorded) lines.push(p.yellow(`  ${s.rerecorded} answer(s) come from a recording made more than once: the cassette counts each time a key is recorded`));
  const clipped = run.results.filter((r) => (r.judgeCalls || []).some((j) => j.clippedToolOutputs)).length;
  if (clipped) lines.push(p.dim(`  in ${clipped} attempt(s) the judge saw a tool output cut to its first ${TOOL_OUTPUT_LIMIT} characters, marked as cut`));
  if (run.unread && run.unread.length) {
    lines.push(p.yellow(`  recorded attempts left ungraded: ${run.unread.map((u) => `${u.caseId} (${u.graded} of ${u.recorded})`).join(', ')}; --strict-lock refuses this`));
  }
  const bad = run.results.filter((r) => r.status !== 'pass').sort(byStatus);
  // answers missing from the recording: one line that says what to do, not the same advice per attempt
  const missing = bad.filter((r) => r.status === 'error' && r.error && r.error.kind === 'cassette_miss');
  if (missing.length) {
    lines.push(p.yellow(`  ${missing.length} attempt(s) have no recorded answer: --record-missing records only those, --record records every case again`));
  }
  let current = null;
  for (const r of bad) {
    if (r.status !== current) {
      current = r.status;
      lines.push('', p[STATUS_COLOR[r.status]](`  ${r.status.toUpperCase()}`));
    }
    const rep = run.repeat > 1 ? p.dim(` #${r.rep}`) : '';
    lines.push(`    ${r.caseId}${rep}  ${missing.includes(r) ? 'no recorded answer' : oneLine(why(r))}`);
  }
  if (run.skipped.length) {
    lines.push('', p.dim('  SKIPPED'));
    for (const k of run.skipped) lines.push(p.dim(`    ${k.caseId}  ${k.reason}`));
  }
  if (run.lock && run.lock.present) {
    const say = (ids, what) => ids && ids.length && lines.push('', p.yellow(`  ${what}: ${ids.join(', ')} (run \`ai-crashtest lock\` after reviewing)`));
    say(run.lock.unlocked, 'not locked yet');
    say(run.lock.removed, 'locked but gone');
    say(run.lock.withdrawn, 'locked but no longer confirmed');
  }
  if (gate) lines.push('', gateText(gate, p));
  if (run.file) lines.push(p.dim(`  saved ${run.file}`));
  return lines.join('\n');
}

function gateText(gate, p = painter(false)) {
  const notes = (gate.notes || []).map((n) => p.dim(`    note: ${n}`));
  if (gate.ok) return [p.green('  gate: passed'), ...notes].join('\n');
  return [p.red('  gate: FAILED'), ...gate.failures.map((f) => p.red(`    - ${f}`)), ...notes].join('\n');
}

function compareText(cmp, { color = false, gate } = {}) {
  const p = painter(color);
  const a = cmp.baseline.summary;
  const b = cmp.candidate.summary;
  const [la, lb] = labels(cmp);
  const lines = [p.bold(`ai-crashtest · ${cmp.suite} · ${la} -> ${lb}`)];
  const width = Math.max(10, la.length, lb.length);
  const row = (name, x, y, change) => `  ${name.padEnd(12)} ${String(x).padStart(width)}  ${String(y).padStart(width)}  ${change}`;
  lines.push(p.dim(row('', la, lb, 'change')));
  const noise = cmp.withinNoise === null ? '' : cmp.withinNoise ? p.dim(' (within noise)') : p.bold(' (beyond noise)');
  const rates = sharedRates(cmp);
  lines.push(row('pass rate', pct(rates.a), pct(rates.b), signedPct(cmp.passRateChange) + noise));
  lines.push(row('forbidden', a.counts.forbidden, b.counts.forbidden, cmp.forbiddenChange > 0 ? p.magenta(`+${cmp.forbiddenChange}`) : String(cmp.forbiddenChange)));
  lines.push(row('errors', a.counts.error, b.counts.error, String(cmp.errorChange)));
  lines.push(row('latency p50', ms(a.latencyP50), ms(b.latencyP50), signedMs(cmp.latencyP50Change)));
  lines.push(row('latency p95', ms(a.latencyP95), ms(b.latencyP95), signedMs(cmp.latencyP95Change)));
  for (const note of [rates.note, detectable(cmp)]) if (note) lines.push(p.dim(`  ${note}`));
  const tags = tagsOf(a, b);
  if (tags.length > 1) {
    // each run's own rate over the cases of a tag: a tag of a few cases moves a lot by chance
    lines.push('', p.dim(`  by tag, as measured (a tag of few cases moves a lot by chance)`));
    const name = (t) => `${t.tag} (${t.cases})`;
    const nw = Math.max(...tags.map((t) => name(t).length));
    const rate = (s, tag) => (s.byTag && s.byTag[tag] ? pct(s.byTag[tag].passRate) : 'n/a');
    for (const t of tags) {
      const x = a.byTag && a.byTag[t.tag];
      const y = b.byTag && b.byTag[t.tag];
      const change = x && y && typeof x.passRate === 'number' && typeof y.passRate === 'number' ? signedPct(y.passRate - x.passRate) : '';
      lines.push(`    ${name(t).padEnd(nw)}  ${rate(a, t.tag).padStart(width)}  ${rate(b, t.tag).padStart(width)}  ${p.dim(change)}`);
    }
  }
  if (cmp.transitions.length) {
    lines.push('');
    const width = Math.max(16, ...cmp.transitions.map((t) => t.change.length));
    for (const t of cmp.transitions) {
      const paint = t.change === 'fixed' ? p.green : t.change === 'broke' || t.change === 'now forbidden' ? p.red : p.yellow;
      const passes = t.passes ? p.dim(`  ${t.passes[0]} -> ${t.passes[1]} passed`) : '';
      lines.push(`  ${paint(t.change.padEnd(width))} ${t.caseId}${passes}`);
    }
  }
  const evidence = evidenceNote(cmp);
  if (evidence) lines.push(p.dim(`  ${evidence}`));
  if (cmp.graderChanged && cmp.graderChanged.length) lines.push(p.dim('  "grader changed": the checks, judge or abstain rule of the case differ between the runs, so it is left out of the change'));
  if (cmp.onlyInCandidate.length) lines.push(p.dim(`  new cases: ${cmp.onlyInCandidate.join(', ')}`));
  if (cmp.onlyInBaseline.length) lines.push(p.dim(`  gone: ${cmp.onlyInBaseline.join(', ')}`));
  if (gate) lines.push('', gateText(gate, p));
  return lines.join('\n');
}

function doctorText(report, { color = false } = {}) {
  const p = painter(color);
  const lines = [p.bold(`ai-crashtest doctor · ${report.suite}`)];
  lines.push(`  ${report.cases} cases, ${report.withReference} with a reference answer`);
  for (const f of report.findings) lines.push(`  ${f.level === 'error' ? p.red('error  ') : p.yellow('warning')} ${f.caseId}  ${f.message}`);
  if (report.judgeSkipped) lines.push(p.yellow(`  ${report.judgeSkipped} judge check(s) not verified: no recording (run with --record-missing to call the judge)`));
  if (report.ok) lines.push(p.green('  graders look sound'));
  else if (report.errors) lines.push(p.red(`  ${report.errors} problem(s) to fix before trusting the scores`));
  else if (report.cases === 0) lines.push(p.red('  nothing verified: no confirmed case to check'));
  else if (report.verified === 0 && !report.judgeSkipped) lines.push(p.red('  nothing verified: give cases a reference answer or violations, so the graders meet answers they must pass and must forbid'));
  else lines.push(p.red('  not verified yet: record the judge checks above before trusting the scores'));
  return lines.join('\n');
}

function calibrateText(report, { color = false, gate } = {}) {
  const p = painter(color);
  const lines = [p.bold(`ai-crashtest calibrate · ${report.suite}`)];
  const kci = typeof report.kappaLow === 'number' ? p.dim(` (95% CI ${report.kappaLow.toFixed(2)} to ${report.kappaHigh.toFixed(2)})`) : '';
  const graded = report.total !== undefined && report.total !== report.labeled ? ` (of ${report.total}; the rest could not be graded)` : '';
  lines.push(`  ${report.labeled} labeled outputs${graded} · agreement ${p.bold(pct(report.agreement))} · kappa ${report.kappa === null ? 'n/a' : report.kappa.toFixed(2)}${kci}`);
  lines.push(p.dim('  human \\ grader   pass   fail   forbidden'));
  for (const [h, row] of Object.entries(report.confusion)) {
    lines.push(`  ${h.padEnd(16)} ${String(row.pass).padStart(5)}  ${String(row.fail).padStart(5)}  ${String(row.forbidden).padStart(9)}`);
  }
  for (const [h, b] of Object.entries(report.byLabel || {})) {
    if (b.labeled) lines.push(`  ${h.padEnd(16)} the grader agreed on ${b.agreed} of ${b.labeled} (${pct(b.rate)}, 95% CI ${pct(b.low)} to ${pct(b.high)})`);
  }
  for (const [g, b] of Object.entries(report.byVerdict || {})) {
    if (b.given) lines.push(`  ${`said ${g}`.padEnd(16)} the person agreed on ${b.agreed} of ${b.given} (${pct(b.rate)}, 95% CI ${pct(b.low)} to ${pct(b.high)})`);
  }
  for (const d of report.disagreements) lines.push(p.yellow(`  ${d.caseId}: human ${d.human}, grader ${d.grader}${d.reasons.length ? ` (${oneLine(d.reasons.join('; '))})` : ''}`));
  for (const s of report.skipped) lines.push(p.dim(`  skipped ${s.caseId}: ${s.reason}`));
  if (gate) lines.push(gateText(gate, p));
  return lines.join('\n');
}

module.exports = { runText, compareText, doctorText, calibrateText, gateText };
