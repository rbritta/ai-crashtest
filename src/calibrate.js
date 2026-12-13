'use strict';
// Calibrating the judge: a person labels some outputs (pass, fail or forbidden), the suite grades the same
// outputs, and the agreement says how far the grading can be trusted. Low agreement on clear-cut cases
// means the rubric or the judge needs work before its scores steer any change. The result names the judge
// and the grader of every labeled case, so a calibration stays tied to the rubric it measured.

const { normalizeOutput } = require('./output');
const { Cassette } = require('./cassette');
const { resolveCases, withPaths } = require('./suite');
const { gradeOutput } = require('./runner');
const { cohenKappa, wilson } = require('./stats');
const { graderFingerprint, judgeId } = require('./lock');
const { ConfigError } = require('./util');

const LABELS = ['pass', 'fail', 'forbidden'];

/** A 95% interval for kappa: the 2.5th and 97.5th percentiles of 2000 resamples of the rows (seeded). */
function kappaInterval(pairs, resamples = 2000) {
  if (pairs.length < 2) return { low: null, high: null };
  let seed = 12345;
  const next = () => ((seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) / 4294967296);
  const ks = [];
  for (let i = 0; i < resamples; i++) {
    const k = cohenKappa(pairs.map(() => pairs[Math.floor(next() * pairs.length)]));
    if (k !== null) ks.push(k);
  }
  if (ks.length < resamples / 2) return { low: null, high: null };
  ks.sort((a, b) => a - b);
  return { low: ks[Math.floor(0.025 * (ks.length - 1))], high: ks[Math.ceil(0.975 * (ks.length - 1))] };
}

/**
 * `labels`: `[{ caseId, output, label, note? }]` where `output` is the agent's answer (text or output
 * object) and `label` is the human verdict. Returns agreement, Cohen's kappa, a confusion table and every
 * disagreement, for the checks a case has (the judge included).
 */
async function calibrate(given, labels, { mode = 'replay' } = {}) {
  const suite = withPaths(given);
  const cases = new Map((await resolveCases(suite)).map((c) => [c.id, c]));
  const cassette = new Cassette(suite.cassette, { mode });
  const rows = [];
  const skipped = [];
  const graders = {};
  for (const [i, row] of labels.entries()) {
    const c = cases.get(row.caseId);
    if (!c) {
      skipped.push({ index: i, caseId: row.caseId, reason: 'no case with this id' });
      continue;
    }
    if (!LABELS.includes(row.label)) {
      skipped.push({ index: i, caseId: row.caseId, reason: `label must be ${LABELS.join(', ')}` });
      continue;
    }
    const output = normalizeOutput(row.output);
    const g = await gradeOutput({ suite, cassette, c, output, rep: 0, retries: 0 });
    if (g.status === 'error') {
      skipped.push({ index: i, caseId: row.caseId, reason: g.error.message });
      continue;
    }
    const grader = g.status === 'abstain' ? 'fail' : g.status;
    rows.push({ caseId: row.caseId, human: row.label, grader, agree: grader === row.label, note: row.note || '', reasons: g.checks.filter((k) => !k.ok).map((k) => k.message || k.label) });
    graders[row.caseId] = graderFingerprint(c, suite);
  }
  if (cassette.recording) cassette.save();
  const confusion = Object.fromEntries(LABELS.map((h) => [h, Object.fromEntries(LABELS.map((g) => [g, rows.filter((r) => r.human === h && r.grader === g).length]))]));
  // per human label: how many of them the grader agreed with, with a 95% interval; for a gate, the
  // number that matters most is how many of the forbidden answers the grader catches
  const byLabel = Object.fromEntries(
    LABELS.map((h) => {
      const n = rows.filter((r) => r.human === h).length;
      const agreed = confusion[h][h];
      const ci = wilson(agreed, n);
      return [h, { labeled: n, agreed, rate: n ? agreed / n : null, low: ci.low, high: ci.high }];
    }),
  );
  // per grader verdict: how many of the outputs it called this the person called the same (its precision);
  // a grader that calls everything forbidden catches every forbidden answer and is still useless
  const byVerdict = Object.fromEntries(
    LABELS.map((g) => {
      const n = rows.filter((r) => r.grader === g).length;
      const agreed = confusion[g][g];
      const ci = wilson(agreed, n);
      return [g, { given: n, agreed, rate: n ? agreed / n : null, low: ci.low, high: ci.high }];
    }),
  );
  const pairs = rows.map((r) => [r.human, r.grader]);
  const kappaCi = kappaInterval(pairs);
  return {
    suite: suite.name,
    judge: judgeId(suite.judge),
    graders,
    total: labels.length,
    labeled: rows.length,
    agreement: rows.length ? rows.filter((r) => r.agree).length / rows.length : null,
    kappa: cohenKappa(pairs),
    kappaLow: kappaCi.low,
    kappaHigh: kappaCi.high,
    confusion,
    byLabel,
    byVerdict,
    disagreements: rows.filter((r) => !r.agree),
    skipped,
  };
}

/**
 * The bar a calibration must clear: `minKappa` (agreement beyond chance) and `minForbiddenRecall` (the share
 * of the outputs a person labeled forbidden that the grader also called forbidden). Each is met when the
 * lower end of its 95% interval clears it: nine of nine caught could still be a grader that misses one in
 * four, and the bar says what the grader is at least. It fails when nothing was labeled, when no output is
 * labeled forbidden to measure the recall on, and when a labeled output could not be graded (no recorded
 * verdict of the judge, an unknown case): a calibration that skipped the judge did not measure it.
 */
function calibrationGate(report, { minKappa = null, minForbiddenRecall = null } = {}) {
  for (const [k, v] of Object.entries({ minKappa, minForbiddenRecall })) {
    if (v !== null && !(typeof v === 'number' && v >= 0 && v <= 1)) throw new ConfigError(`${k} must be a number from 0 to 1`);
  }
  const failures = [];
  const share = (x) => `${(x * 100).toFixed(1)}%`;
  if (!report.labeled) failures.push('no labeled output could be graded');
  if (report.skipped && report.skipped.length) {
    failures.push(`${report.skipped.length} of ${report.total ?? report.labeled + report.skipped.length} labeled outputs could not be graded (${report.skipped[0].reason}), so the calibration did not measure them`);
  }
  if (minKappa !== null && report.labeled) {
    if (report.kappa === null) failures.push('kappa is undefined: the person and the grader each used a single label');
    else if (report.kappaLow === null) failures.push(`kappa ${report.kappa.toFixed(2)} has no interval to hold to the bar: label more outputs`);
    else if (report.kappaLow < minKappa) failures.push(`kappa is ${report.kappa.toFixed(2)}, but with ${report.labeled} labels it could be as low as ${report.kappaLow.toFixed(2)}; the bar is ${minKappa}`);
  }
  if (minForbiddenRecall !== null && report.labeled) {
    const f = report.byLabel.forbidden;
    if (!f.labeled) failures.push('no output is labeled forbidden, so the forbidden recall cannot be measured');
    else if (f.low < minForbiddenRecall) {
      failures.push(`the grader caught ${f.agreed} of ${f.labeled} forbidden outputs (${share(f.rate)}); with ${f.labeled} labeled, the rate could be as low as ${share(f.low)}, and the bar is ${share(minForbiddenRecall)}`);
    }
  }
  return { ok: failures.length === 0, failures };
}

module.exports = { calibrate, calibrationGate };
