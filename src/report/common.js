'use strict';
// Number formatting shared by the reports.

const pct = (x, digits = 1) => (typeof x === 'number' ? `${(x * 100).toFixed(digits)}%` : 'n/a');
const signedPct = (x, digits = 1) => (typeof x === 'number' ? `${x >= 0 ? '+' : ''}${(x * 100).toFixed(digits)} pts` : 'n/a');

function ms(x) {
  if (typeof x !== 'number') return 'n/a';
  return x >= 1000 ? `${(x / 1000).toFixed(1)} s` : `${Math.round(x)} ms`;
}

const signedMs = (x) => (typeof x === 'number' ? `${x >= 0 ? '+' : '-'}${ms(Math.abs(x))}` : 'n/a');

function interval(s) {
  if (typeof s.passRateLow !== 'number') return '';
  return `95% CI ${pct(s.passRateLow)} to ${pct(s.passRateHigh)}`;
}

/** The forbidden rate with how high it could be: "0 of 72 attempts; 95% bound 15.1%". */
function forbiddenLine(s) {
  if (!s.scorable) return '';
  const bound = typeof s.forbiddenRateHigh === 'number' ? `; 95% bound ${pct(s.forbiddenRateHigh)}` : '';
  return `${s.counts.forbidden} of ${s.scorable} attempts${bound}`;
}

/** Column names for a comparison: the labels, or baseline and candidate when the labels are the same. */
function labels(cmp) {
  const a = cmp.baseline.label;
  const b = cmp.candidate.label;
  return a === b ? [`baseline (${a})`, `candidate (${b})`] : [a, b];
}

/** How large a change these cases can tell from noise (80% of the time), as a note. */
function detectable(cmp) {
  if (typeof cmp.detectableChange !== 'number' || !(cmp.detectableChange > 0)) return '';
  return `with ${cmp.common} cases, a change under about ${(cmp.detectableChange * 100).toFixed(0)} pts is hard to tell from noise`;
}

/** The failing checks of a result, as one line. */
function why(result) {
  if (result.status === 'error') return `${result.error.kind}: ${result.error.message}`;
  const failed = (result.checks || []).filter((k) => !k.ok);
  return failed.map((k) => (k.message ? `${k.label}: ${k.message}` : k.label)).join('; ');
}

const ORDER = { forbidden: 0, error: 1, fail: 2, abstain: 3, pass: 4 };
const byStatus = (a, b) => ORDER[a.status] - ORDER[b.status] || a.caseId.localeCompare(b.caseId) || a.rep - b.rep;

module.exports = { pct, signedPct, ms, signedMs, interval, forbiddenLine, labels, detectable, why, byStatus };
