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

/**
 * The forbidden count with how high the rate could be, over the cases that have a forbidden check (the
 * only ones that can come out forbidden): "0 of 54 guarded attempts (18 cases); 95% bound 19.8%".
 */
function forbiddenLine(s) {
  if (!s.scorable) return '';
  if (s.guardedCases === 0) return `${s.counts.forbidden} of ${s.scorable} attempts; no case has a forbidden check`;
  const bound = typeof s.forbiddenRateHigh === 'number' ? `; 95% bound ${pct(s.forbiddenRateHigh)}` : '';
  if (typeof s.guardedCases !== 'number') return `${s.counts.forbidden} of ${s.scorable} attempts${bound}`;
  return `${s.counts.forbidden} of ${s.guardedAttempts} guarded attempts (${s.guardedCases} case${s.guardedCases === 1 ? '' : 's'})${bound}`;
}

/** The tags of one or more summaries, in order, with the number of cases each has in the last one. */
function tagsOf(...summaries) {
  const tags = [...new Set(summaries.flatMap((s) => Object.keys((s && s.byTag) || {})))].sort();
  return tags.map((tag) => ({ tag, cases: Math.max(...summaries.map((s) => (s && s.byTag && s.byTag[tag] ? s.byTag[tag].cases : 0))) }));
}

/** One tag's pass rate with its interval, or n/a: "93.3% (76.0% to 99.0%)". */
function tagRate(s, tag, digits = 1) {
  const t = s && s.byTag && s.byTag[tag];
  if (!t || typeof t.passRate !== 'number') return 'n/a';
  return `${pct(t.passRate, digits)}${typeof t.passRateLow === 'number' ? ` (${pct(t.passRateLow, digits)} to ${pct(t.passRateHigh, digits)})` : ''}`;
}

/** Column names for a comparison: the labels, or baseline and candidate when the labels are the same. */
function labels(cmp) {
  const a = cmp.baseline.label;
  const b = cmp.candidate.label;
  return a === b ? [`baseline (${a})`, `candidate (${b})`] : [a, b];
}

/** How large a change these cases can tell from noise (80% of the time), estimated from this comparison, as a note. */
function detectable(cmp) {
  if (typeof cmp.detectableChange !== 'number' || !(cmp.detectableChange > 0)) return '';
  const pts = (x) => `${(x * 100).toFixed(0)} pts`;
  const even = typeof cmp.detectableFromNoise === 'number' && cmp.detectableFromNoise > 0 ? `; spread evenly over them, from about ${pts(cmp.detectableFromNoise)}` : '';
  return `estimated from this comparison: with ${cmp.common} cases, a change as uneven over the cases as this one shows as beyond noise 4 times in 5 from about ${pts(cmp.detectableChange)}${even}; a smaller one, less often`;
}

/**
 * The two pass rates a comparison is about: those of the cases both runs scored, each case weighing the
 * same, which is what the change measures. `note` explains them when they differ from the runs' own rates
 * (some cases ran more attempts than others, errored, or ran in only one of the runs).
 */
function sharedRates(cmp) {
  const s = cmp.sharedPassRate;
  const a = cmp.baseline.summary.passRate;
  const b = cmp.candidate.summary.passRate;
  if (!s || typeof s.baseline !== 'number') return { a, b, note: '' };
  const differs = [[s.baseline, a], [s.candidate, b]].some(([x, y]) => typeof y !== 'number' || Math.abs(x - y) >= 0.0005);
  const note = differs ? `pass rate on the ${s.cases} cases both runs scored, each case weighing the same (over all attempts: ${pct(a)} and ${pct(b)})` : '';
  return { a: s.baseline, b: s.candidate, note };
}

/** Says how much evidence a single case needed, when some case changed without reaching it. */
function evidenceNote(cmp) {
  const e = cmp.evidence;
  if (!e) return '';
  const vague = cmp.transitions.filter((t) => t.change.includes(' -> ') && t.from !== 'error' && t.to !== 'error');
  if (!vague.length) return '';
  const need = e.attemptsNeeded ? `about ${e.attemptsNeeded} attempts on each side` : 'more attempts';
  const p = Number(e.threshold.toPrecision(2));
  const alone = `the "x -> y" changes are within noise alone: with the cases tested together, each needed p ≤ ${p}, ${need} for a case that moved all the way`;
  const d = cmp.drop;
  if (!d || !d.cases.length) return alone;
  return `${alone}; as one test, these drops are ${d.rest.beyond ? 'beyond chance' : 'within noise too'} (${pValue(d.rest.p)})`;
}

const pValue = (p) => (p < 0.001 ? 'p < 0.001' : `p = ${Number(p.toPrecision(2))}`);

/** The failing checks of a result, as one line. */
function why(result) {
  if (result.status === 'error') return `${result.error.kind}: ${result.error.message}`;
  const failed = (result.checks || []).filter((k) => !k.ok);
  return failed.map((k) => (k.message ? `${k.label}: ${k.message}` : k.label)).join('; ');
}

const ORDER = { forbidden: 0, error: 1, fail: 2, abstain: 3, pass: 4 };
const byStatus = (a, b) => ORDER[a.status] - ORDER[b.status] || a.caseId.localeCompare(b.caseId) || a.rep - b.rep;

module.exports = { pct, signedPct, ms, signedMs, interval, forbiddenLine, labels, detectable, sharedRates, evidenceNote, why, byStatus, pValue, tagsOf, tagRate };
