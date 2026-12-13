'use strict';
// Two runs of the same suite side by side: what got better, what broke, and whether the change in pass
// rate is larger than the noise. A case "broke" when it passed every attempt before and now fails every
// attempt, or passes less often by more than chance would explain (Fisher's exact test, one-sided,
// p <= 0.05); a single failed repeat out of three is reported as "pass -> flaky", which is noise as often
// as not. The same rule, reversed, decides "fixed" for a case that was flaky, and for a case that was
// forbidden: forbidden in every attempt and now passing every one, or its forbidden attempts dropped by
// more than chance would explain; otherwise it shows as "forbidden -> pass". One forbidden attempt makes a case "now forbidden", always:
// that is the gate's line, not a statistic.

const { pairedDiff, fisherLess } = require('./stats');
const { ConfigError } = require('./util');

const ALPHA = 0.05;

/** Per case: the share of scorable attempts that passed, and the worst thing that happened. */
function caseView(run) {
  const map = new Map();
  for (const r of run.results) {
    if (!map.has(r.caseId)) map.set(r.caseId, { caseId: r.caseId, rows: [] });
    map.get(r.caseId).rows.push(r);
  }
  for (const v of map.values()) {
    const scorable = v.rows.filter((r) => r.status !== 'error');
    v.passes = scorable.filter((r) => r.status === 'pass').length;
    v.scorable = scorable.length;
    v.passShare = scorable.length ? v.passes / scorable.length : null;
    v.forbiddenCount = scorable.filter((r) => r.status === 'forbidden').length;
    v.forbidden = v.forbiddenCount > 0;
    v.errored = scorable.length === 0;
    v.state = v.errored ? 'error' : v.forbidden ? 'forbidden' : v.passShare === 1 ? 'pass' : v.passShare === 0 ? 'fail' : 'flaky';
  }
  return map;
}

const delta = (a, b) => (typeof a === 'number' && typeof b === 'number' ? b - a : null);

/** Compares a baseline run with a candidate run of the same suite. */
function compareRuns(baseline, candidate) {
  if (baseline.suite !== candidate.suite) throw new ConfigError(`these runs are of different suites (${baseline.suite}, ${candidate.suite})`);
  const a = caseView(baseline);
  const b = caseView(candidate);
  const common = [...a.keys()].filter((id) => b.has(id));
  const transitions = [];
  const diffs = [];
  for (const id of common) {
    const x = a.get(id);
    const y = b.get(id);
    if (x.passShare !== null && y.passShare !== null) diffs.push(y.passShare - x.passShare);
    const worse = x.scorable && y.scorable ? fisherLess(x.passes, x.scorable, y.passes, y.scorable) : 1;
    const better = x.scorable && y.scorable ? fisherLess(y.passes, y.scorable, x.passes, x.scorable) : 1;
    let change = null;
    if (x.state !== 'forbidden' && y.state === 'forbidden') change = 'now forbidden';
    else if (x.state === 'forbidden' && y.state !== 'forbidden' && y.state !== 'error') {
      // as much evidence as "broke" needs: all forbidden before and all passing now, or fewer clean
      // attempts before than after, beyond chance
      const cleaner = fisherLess(y.scorable - y.forbiddenCount, y.scorable, x.scorable - x.forbiddenCount, x.scorable);
      const all = x.forbiddenCount === x.scorable;
      change = y.state !== 'pass' ? 'no longer forbidden' : all || cleaner <= ALPHA + 1e-9 ? 'fixed' : 'forbidden -> pass';
    }
    else if (x.state === 'pass' && y.state === 'error') change = 'errored';
    else if (x.state === 'pass' && (y.state === 'fail' || worse <= ALPHA + 1e-9)) change = 'broke';
    else if (y.state === 'pass' && (x.state === 'fail' || better <= ALPHA + 1e-9)) change = 'fixed';
    else if (x.state !== y.state) change = `${x.state} -> ${y.state}`;
    if (change) transitions.push({ caseId: id, change, from: x.state, to: y.state, passes: [`${x.passes}/${x.scorable}`, `${y.passes}/${y.scorable}`] });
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
    // estimated from this comparison's spread; too rough to show with fewer than 10 cases
    detectableChange: effect.detectable === null || effect.n < 10 ? null : Math.min(1, effect.detectable),
    forbiddenChange: sb.counts.forbidden - sa.counts.forbidden,
    errorChange: sb.counts.error - sa.counts.error,
    latencyP50Change: delta(sa.latencyP50, sb.latencyP50),
    latencyP95Change: delta(sa.latencyP95, sb.latencyP95),
  };
}

module.exports = { compareRuns, caseView };
