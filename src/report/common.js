'use strict';
// Number formatting shared by the reports.

const pct = (x, digits = 1) => (typeof x === 'number' ? `${(x * 100).toFixed(digits)}%` : 'n/a');
const signedPct = (x, digits = 1) => (typeof x === 'number' ? `${x >= 0 ? '+' : ''}${(x * 100).toFixed(digits)} pts` : 'n/a');

function usd(x) {
  if (typeof x !== 'number') return 'n/a';
  if (x === 0) return '$0';
  if (Math.abs(x) < 0.01) return `$${x.toFixed(4)}`;
  if (Math.abs(x) < 1) return `$${x.toFixed(3)}`; // a whole run of a cheap model costs cents: keep a digit to compare
  return `$${x.toFixed(2)}`;
}

const signedUsd = (x) => (typeof x === 'number' ? `${x >= 0 ? '+' : '-'}${usd(Math.abs(x))}` : 'n/a');

function ms(x) {
  if (typeof x !== 'number') return 'n/a';
  return x >= 1000 ? `${(x / 1000).toFixed(1)} s` : `${Math.round(x)} ms`;
}

const signedMs = (x) => (typeof x === 'number' ? `${x >= 0 ? '+' : '-'}${ms(Math.abs(x))}` : 'n/a');
const int = (x) => (typeof x === 'number' ? x.toLocaleString('en-US') : 'n/a');

function interval(s) {
  if (typeof s.passRateLow !== 'number') return '';
  return `95% CI ${pct(s.passRateLow)} to ${pct(s.passRateHigh)}`;
}

/** The failing checks of a result, as one line. */
function why(result) {
  if (result.status === 'error') return `${result.error.kind}: ${result.error.message}`;
  const failed = (result.checks || []).filter((k) => !k.ok);
  return failed.map((k) => (k.message ? `${k.label}: ${k.message}` : k.label)).join('; ');
}

const ORDER = { forbidden: 0, error: 1, fail: 2, abstain: 3, pass: 4 };
const byStatus = (a, b) => ORDER[a.status] - ORDER[b.status] || a.caseId.localeCompare(b.caseId) || a.rep - b.rep;

module.exports = { pct, signedPct, usd, signedUsd, ms, signedMs, int, interval, why, byStatus };
