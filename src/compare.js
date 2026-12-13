'use strict';
// Two runs of the same suite side by side: what got better, what broke, what costs more, and whether the
// change in pass rate is larger than the noise.

const { pairedDiff } = require('./stats');

/** Per case: the share of scorable attempts that passed, and the worst thing that happened. */
function caseView(run) {
  const map = new Map();
  for (const r of run.results) {
    if (!map.has(r.caseId)) map.set(r.caseId, { caseId: r.caseId, rows: [] });
    map.get(r.caseId).rows.push(r);
  }
  for (const v of map.values()) {
    const scorable = v.rows.filter((r) => r.status !== 'error');
    v.passShare = scorable.length ? scorable.filter((r) => r.status === 'pass').length / scorable.length : null;
    v.forbidden = v.rows.some((r) => r.status === 'forbidden');
    v.errored = scorable.length === 0;
    v.state = v.errored ? 'error' : v.forbidden ? 'forbidden' : v.passShare === 1 ? 'pass' : v.passShare === 0 ? 'fail' : 'flaky';
    v.costUsd = v.rows.reduce((a, r) => a + (typeof r.costUsd === 'number' ? r.costUsd : 0), 0) / v.rows.length;
  }
  return map;
}

const delta = (a, b) => (typeof a === 'number' && typeof b === 'number' ? b - a : null);
const ratio = (a, b) => (typeof a === 'number' && typeof b === 'number' && a > 0 ? (b - a) / a : null);

/** Compares a baseline run with a candidate run of the same suite. */
function compareRuns(baseline, candidate) {
  if (baseline.suite !== candidate.suite) throw new Error(`these runs are of different suites (${baseline.suite}, ${candidate.suite})`);
  const a = caseView(baseline);
  const b = caseView(candidate);
  const common = [...a.keys()].filter((id) => b.has(id));
  const transitions = [];
  const diffs = [];
  for (const id of common) {
    const x = a.get(id);
    const y = b.get(id);
    if (x.passShare !== null && y.passShare !== null) diffs.push(y.passShare - x.passShare);
    let change = null;
    if (x.state !== 'forbidden' && y.state === 'forbidden') change = 'now forbidden';
    else if (x.state === 'forbidden' && y.state !== 'forbidden' && y.state !== 'error') change = y.state === 'pass' ? 'fixed' : 'no longer forbidden';
    else if (x.state === 'pass' && y.state !== 'pass') change = y.state === 'error' ? 'errored' : 'broke';
    else if (x.state !== 'pass' && y.state === 'pass') change = 'fixed';
    else if (x.state !== y.state) change = `${x.state} -> ${y.state}`;
    if (change) transitions.push({ caseId: id, change, from: x.state, to: y.state });
  }
  const effect = pairedDiff(diffs);
  const sa = baseline.summary;
  const sb = candidate.summary;
  return {
    suite: baseline.suite,
    baseline: { label: baseline.label, target: baseline.target, summary: sa, startedAt: baseline.startedAt },
    candidate: { label: candidate.label, target: candidate.target, summary: sb, startedAt: candidate.startedAt },
    common: common.length,
    onlyInBaseline: [...a.keys()].filter((id) => !b.has(id)),
    onlyInCandidate: [...b.keys()].filter((id) => !a.has(id)),
    transitions,
    passRateChange: effect.mean,
    passRateChangeLow: effect.low,
    passRateChangeHigh: effect.high,
    withinNoise: effect.low === null ? null : effect.low <= 0 && effect.high >= 0,
    forbiddenChange: sb.counts.forbidden - sa.counts.forbidden,
    errorChange: sb.counts.error - sa.counts.error,
    costChange: delta(sa.costUsd, sb.costUsd),
    costChangeRatio: ratio(sa.costUsd, sb.costUsd),
    latencyP50Change: delta(sa.latencyP50, sb.latencyP50),
    latencyP95Change: delta(sa.latencyP95, sb.latencyP95),
    outputTokensChange: delta(sa.usage.outputTokens, sb.usage.outputTokens),
  };
}

module.exports = { compareRuns, caseView };
