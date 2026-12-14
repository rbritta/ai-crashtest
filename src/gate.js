'use strict';
// The CI gate: the rules a run (or a comparison) must meet for the change to go in.
// By default a FORBIDDEN result or an errored attempt fails the gate; everything else is opt-in.

const DEFAULTS = Object.freeze({
  maxForbidden: 0,
  maxErrors: 0,
  minPassRate: null,
  maxDrop: null,
  noRegressions: false,
});

const pct = (x) => `${(x * 100).toFixed(1)}%`;
const pts = (x) => `${(x * 100).toFixed(1)} pts`;
const pValue = (p) => (p < 0.001 ? 'p < 0.001' : `p = ${Number(p.toPrecision(2))}`);

/** Checks a run's summary, and the comparison with a baseline when there is one. Returns `{ ok, failures }`. */
function evaluateGate({ summary, comparison }, rules = {}) {
  const r = { ...DEFAULTS, ...Object.fromEntries(Object.entries(rules).filter(([, v]) => v !== undefined)) };
  const failures = [];
  const notes = [];
  if (!summary.attempts) failures.push('no attempt ran');
  if (r.maxForbidden !== null && summary.counts.forbidden > r.maxForbidden) {
    failures.push(`${summary.counts.forbidden} forbidden result(s); the limit is ${r.maxForbidden}`);
  }
  if (r.maxErrors !== null && summary.counts.error > r.maxErrors) {
    failures.push(`${summary.counts.error} attempt(s) errored, so the run is incomplete; the limit is ${r.maxErrors}`);
  }
  if (r.minPassRate !== null && (summary.passRate === null || summary.passRate < r.minPassRate)) {
    failures.push(`pass rate ${summary.passRate === null ? 'n/a' : pct(summary.passRate)} is below ${pct(r.minPassRate)}`);
  }
  if (comparison) {
    if (r.maxDrop !== null && comparison.passRateChange !== null && comparison.passRateChange < -r.maxDrop) {
      failures.push(`pass rate dropped ${pts(-comparison.passRateChange)} against ${comparison.baseline.label}; the limit is ${pts(r.maxDrop)}`);
    }
    if (r.noRegressions) {
      const broke = comparison.transitions.filter((t) => t.change === 'broke' || t.change === 'now forbidden');
      if (broke.length) failures.push(`${broke.length} case(s) that passed now fail or turned forbidden: ${broke.map((t) => t.caseId).join(', ')}`);
      // several cases that each passed less, beyond chance together, though none is alone
      const drop = comparison.drop;
      const together = drop && drop.beyond && drop.rest.beyond ? drop.cases : [];
      if (together.length) failures.push(`${together.length}${broke.length ? ' more' : ''} case(s) passed less often, beyond chance together (${pValue(drop.rest.p)}): ${together.join(', ')}`);
      // a deleted case is the easiest way to hide one that broke, and a case that errors in every attempt the next
      if (comparison.onlyInBaseline.length) failures.push(`${comparison.onlyInBaseline.length} case(s) of the baseline did not run: ${comparison.onlyInBaseline.join(', ')}`);
      const errored = comparison.transitions.filter((t) => t.to === 'error' && t.from !== 'error');
      if (errored.length) failures.push(`${errored.length} case(s) of the baseline errored in every attempt, so nothing of them was graded: ${errored.map((t) => t.caseId).join(', ')}`);
      // a drop too small to tell from noise does not fail the gate, but it is said, with what it would take
      // (every case that passed less: from pass or flaky, down to flaky or fail)
      const fell = drop ? new Set(drop.cases) : null;
      const dropped = comparison.transitions.filter((t) => t.change.includes(' -> ') && !together.includes(t.caseId) && (fell ? fell.has(t.caseId) : t.from === 'pass' && (t.to === 'fail' || t.to === 'flaky')));
      if (dropped.length) {
        const e = comparison.evidence;
        const need = e && e.attemptsNeeded ? `; a case needs about ${e.attemptsNeeded} attempts on each side before a drop can count alone` : '';
        const p = drop && drop.cases.length ? ` (together, ${pValue(drop.rest.p)})` : '';
        notes.push(`${dropped.length} case(s) passed less often, within noise${p}${need}: ${dropped.map((t) => t.caseId).join(', ')}`);
      }
      if (comparison.graderChanged && comparison.graderChanged.length) {
        notes.push(`${comparison.graderChanged.length} case(s) were graded differently in the baseline and left out: ${comparison.graderChanged.join(', ')}`);
      }
    }
  }
  return { ok: failures.length === 0, failures, notes, rules: r };
}

module.exports = { evaluateGate, GATE_DEFAULTS: DEFAULTS };
