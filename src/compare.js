'use strict';
// Two runs of the same suite side by side: what got better, what broke, and whether the change in pass
// rate is larger than the noise.
//
// A case "broke" when it passes less often than before by more than chance would explain, and "fixed" when
// it now passes every attempt and passes more often by more than chance would explain (Fisher's exact test,
// one-sided). The cases are tested together: a suite of 200 cases run twice by the same agent would
// otherwise show a few "broke" by luck every time. Tarone's correction keeps the chance that any case is
// flagged by noise at 5%, and counts only the cases that could have shown a change at all. A case that
// passed 1 of 1 and now fails 1 of 1 has not shown that it broke: it shows as "pass -> fail", and the
// comparison says how many attempts a case needs before a change can show; a case that passed some attempts
// in both runs, more or fewer of them, shows as "flaky -> flaky". Three cases that each went from
// passing to failing are another matter: one test over all the cases (`drop`, see dropTest) says whether
// the ones that passed less are beyond chance together. A forbidden case that stops
// being forbidden counts as "fixed" by the same rule, on its forbidden attempts. One forbidden attempt makes
// a case "now forbidden", always: that is the gate's line, not a statistic. A case whose checks, judge or
// abstain rule differ between the runs is not compared: "grader changed".

const { pairedDiff, detectableFromNoise, fisherLess, fisherLessFloor, taroneThreshold, attemptsToShow, dropTest } = require('./stats');
const { ConfigError } = require('./util');

const ALPHA = 0.05;
const EPS = 1e-9;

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
const mean = (xs) => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : null);

/** One-sided test that `hi` (k1 of n1) beats `lo` (k2 of n2), with the smallest p-value its margins allow. */
const test = (k1, n1, k2, n2) => ({ p: fisherLess(k1, n1, k2, n2), floor: fisherLessFloor(k1 + k2, n1, n2) });

/**
 * Whether the change in pass rate is within noise. When every case moved by the same amount the interval
 * has no width and says nothing: then n cases all moving the same way is chance one time in 2^(n-1) (a
 * sign test), beyond chance from 6 cases.
 */
function withinNoise(effect) {
  if (effect.low === null) return null;
  if (effect.low === effect.high && effect.mean !== 0) return effect.n < 6;
  return effect.low <= 0 && effect.high >= 0;
}

/** Compares a baseline run with a candidate run of the same suite. */
function compareRuns(baseline, candidate) {
  if (baseline.suite !== candidate.suite) throw new ConfigError(`these runs are of different suites (${baseline.suite}, ${candidate.suite})`);
  const a = caseView(baseline);
  const b = caseView(candidate);
  const ga = baseline.graders || null;
  const gb = candidate.graders || null;
  const common = [...a.keys()].filter((id) => b.has(id));
  const graderChanged = ga && gb ? common.filter((id) => ga[id] && gb[id] && ga[id] !== gb[id]) : [];
  const regraded = new Set(graderChanged);
  const compared = common.filter((id) => !regraded.has(id));

  // every case gets a test in each direction; the corrections are set over all of them at once
  const worse = new Map();
  const better = new Map();
  for (const id of compared) {
    const x = a.get(id);
    const y = b.get(id);
    if (!x.scorable || !y.scorable) continue;
    worse.set(id, test(x.passes, x.scorable, y.passes, y.scorable));
    // out of forbidden, the evidence is the forbidden attempts going away; otherwise, the passes coming
    better.set(id, x.forbidden
      ? test(y.scorable - y.forbiddenCount, y.scorable, x.scorable - x.forbiddenCount, x.scorable)
      : test(y.passes, y.scorable, x.passes, x.scorable));
  }
  const worseCut = taroneThreshold([...worse.values()].map((t) => t.floor), ALPHA);
  const betterCut = taroneThreshold([...better.values()].map((t) => t.floor), ALPHA);
  const shown = (tests, cut, id) => tests.has(id) && tests.get(id).p <= cut.threshold + EPS;
  // and one test for all the cases together, which goes first: a case only "broke" when the cases as a
  // whole passed less beyond chance, so the two together raise a false alarm at most 5% of the time
  const drops = (ids) => {
    const cases = [];
    const dropped = [];
    for (const id of ids) {
      const x = a.get(id);
      const y = b.get(id);
      if (!x.scorable || !y.scorable) continue;
      cases.push({ a: x.passes, n1: x.scorable, b: y.passes, n2: y.scorable });
      if (y.passes * x.scorable < x.passes * y.scorable) dropped.push(id);
    }
    const p = dropped.length ? dropTest(cases).p : 1;
    return { cases: dropped, p, beyond: dropped.length > 0 && p <= ALPHA + EPS };
  };
  const all = drops(compared);

  const transitions = [];
  const diffs = [];
  const counts = [];
  const sharedA = [];
  const sharedB = [];
  for (const id of common) {
    const x = a.get(id);
    const y = b.get(id);
    const passes = [`${x.passes}/${x.scorable}`, `${y.passes}/${y.scorable}`];
    if (regraded.has(id)) {
      transitions.push({ caseId: id, change: 'grader changed', from: x.state, to: y.state, passes });
      continue;
    }
    if (x.passShare !== null && y.passShare !== null) {
      diffs.push(y.passShare - x.passShare);
      counts.push({ a: x.passes, n1: x.scorable, b: y.passes, n2: y.scorable });
      sharedA.push(x.passShare);
      sharedB.push(y.passShare);
    }
    let change = null;
    if (x.state !== 'forbidden' && y.state === 'forbidden') change = 'now forbidden';
    else if (x.state === 'forbidden' && y.state !== 'forbidden' && y.state !== 'error') {
      change = y.state !== 'pass' ? 'no longer forbidden' : shown(better, betterCut, id) ? 'fixed' : 'forbidden -> pass';
    } else if (x.state === 'pass' && y.state === 'error') change = 'errored';
    else if (all.beyond && shown(worse, worseCut, id)) change = 'broke';
    else if (y.state === 'pass' && shown(better, betterCut, id)) change = 'fixed';
    else if (x.state !== y.state) change = `${x.state} -> ${y.state}`;
    // a case that passes some attempts in both runs, more or fewer of them: within noise, and still said
    else if (x.state === 'flaky' && x.passShare !== y.passShare) change = 'flaky -> flaky';
    if (change) transitions.push({ caseId: id, change, from: x.state, to: y.state, passes });
  }
  // the cases that passed less besides those named, tested as one: beyond chance or not without them
  const named = new Set(transitions.filter((t) => t.change === 'broke' || t.change === 'now forbidden').map((t) => t.caseId));
  const rest = named.size ? drops(compared.filter((id) => !named.has(id))) : all;
  const effect = pairedDiff(diffs);
  const noiseLine = detectableFromNoise(counts);
  const sa = baseline.summary;
  const sb = candidate.summary;
  return {
    suite: baseline.suite,
    baseline: { label: baseline.label, target: baseline.target, summary: sa, startedAt: baseline.startedAt },
    candidate: { label: candidate.label, target: candidate.target, summary: sb, startedAt: candidate.startedAt },
    common: common.length,
    onlyInBaseline: [...a.keys()].filter((id) => !b.has(id)),
    onlyInCandidate: [...b.keys()].filter((id) => !a.has(id)),
    graderChanged,
    gradersKnown: !!(ga && gb),
    transitions,
    // the pass rate on the cases both runs scored, each case weighing the same: the change below is the
    // difference of these two, so the two can never disagree in sign
    sharedPassRate: { baseline: mean(sharedA), candidate: mean(sharedB), cases: diffs.length },
    passRateChange: effect.mean,
    passRateChangeLow: effect.low,
    passRateChangeHigh: effect.high,
    withinNoise: withinNoise(effect),
    // the smallest change shown beyond noise 80% of the time: as unevenly spread over the cases as this
    // one (the spread of the per-case differences, which holds how unevenly the real change fell), and
    // spread evenly (how much the attempts of a case vary within each run, the noise alone). Too rough to
    // show with fewer than 10 cases; the second is unknown when no case ran twice.
    detectableChange: effect.detectable === null || effect.n < 10 ? null : Math.min(1, effect.detectable),
    detectableFromNoise: noiseLine === null || counts.length < 10 ? null : Math.min(1, noiseLine),
    // how much a single case had to show: the p-value it needed, and the attempts on each side before
    // passing all and then failing all could get there
    evidence: { alpha: ALPHA, tests: worseCut.tests, threshold: worseCut.threshold, attemptsNeeded: attemptsToShow(worseCut.threshold) },
    // the cases that passed less often, as one test: `p` and `beyond` over all of them, and `rest`, the
    // same for those that neither broke nor turned forbidden, which `cases` lists
    drop: { p: all.p, beyond: all.beyond, cases: rest.cases, rest: { p: rest.p, beyond: rest.beyond } },
    forbiddenChange: sb.counts.forbidden - sa.counts.forbidden,
    errorChange: sb.counts.error - sa.counts.error,
    latencyP50Change: delta(sa.latencyP50, sb.latencyP50),
    latencyP95Change: delta(sa.latencyP95, sb.latencyP95),
  };
}

module.exports = { compareRuns, caseView };
