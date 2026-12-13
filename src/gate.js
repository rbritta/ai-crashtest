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

/** Checks a run's summary, and the comparison with a baseline when there is one. Returns `{ ok, failures }`. */
function evaluateGate({ summary, comparison }, rules = {}) {
  const r = { ...DEFAULTS, ...Object.fromEntries(Object.entries(rules).filter(([, v]) => v !== undefined)) };
  const failures = [];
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
      // a deleted case is the easiest way to hide one that broke
      if (comparison.onlyInBaseline.length) failures.push(`${comparison.onlyInBaseline.length} case(s) of the baseline did not run: ${comparison.onlyInBaseline.join(', ')}`);
    }
  }
  return { ok: failures.length === 0, failures, rules: r };
}

module.exports = { evaluateGate, GATE_DEFAULTS: DEFAULTS };
