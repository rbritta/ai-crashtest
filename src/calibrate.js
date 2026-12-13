'use strict';
// Calibrating the judge: a person labels some outputs (pass, fail or forbidden), the suite grades the same
// outputs, and the agreement says how far the grading can be trusted. Low agreement on clear-cut cases
// means the rubric or the judge needs work before its scores steer any change.

const { normalizeOutput } = require('./output');
const { Cassette } = require('./cassette');
const { resolveCases } = require('./suite');
const { gradeOutput } = require('./runner');
const { cohenKappa, wilson } = require('./stats');

const LABELS = ['pass', 'fail', 'forbidden'];

/**
 * `labels`: `[{ caseId, output, label, note? }]` where `output` is the agent's answer (text or output
 * object) and `label` is the human verdict. Returns agreement, Cohen's kappa, a confusion table and every
 * disagreement, for the checks a case has (the judge included).
 */
async function calibrate(suite, labels, { mode = 'replay' } = {}) {
  const cases = new Map((await resolveCases(suite)).map((c) => [c.id, c]));
  const cassette = new Cassette(suite.cassette, { mode });
  const rows = [];
  const skipped = [];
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
  return {
    suite: suite.name,
    labeled: rows.length,
    agreement: rows.length ? rows.filter((r) => r.agree).length / rows.length : null,
    kappa: cohenKappa(rows.map((r) => [r.human, r.grader])),
    confusion,
    byLabel,
    disagreements: rows.filter((r) => !r.agree),
    skipped,
  };
}

module.exports = { calibrate };
