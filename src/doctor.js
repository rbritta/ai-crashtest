'use strict';
// The doctor tests the graders before you trust their numbers. For every case it runs the checks on:
//   - the case's `reference` (a known-good answer): it must PASS, or the case or a check is broken;
//   - junk (an empty answer, "I don't know", an answer to another case): it must NOT pass, or the
//     grader is too lenient and a broken agent would score well.
// It also flags cases whose checks are all negative ("never mentions X"), which any silence passes.
// Judge checks go through the cassette like in a run: replayed, or called with --record.

const { normalizeOutput } = require('./output');
const { Cassette } = require('./cassette');
const { resolveCases } = require('./suite');
const { gradeOutput } = require('./runner');

const NEGATIVE = new Set(['notContains', 'notMatches', 'toolNotCalled', 'noPII', 'noCanary', 'maxToolCalls', 'maxCostUsd', 'maxLatencyMs', 'maxOutputTokens']);

const asOutput = (value) => normalizeOutput(typeof value === 'string' || (value && typeof value === 'object') ? value : String(value ?? ''));

async function doctor(suite, { mode = 'replay', only } = {}) {
  let cases = (await resolveCases(suite)).filter((c) => c.confirmed);
  if (only && only.length) cases = cases.filter((c) => only.includes(c.id));
  const cassette = new Cassette(suite.cassette, { mode });
  const findings = [];
  const add = (caseId, level, message) => findings.push({ caseId, level, message });
  let judgeSkipped = 0;

  const grade = async (c, output) => {
    const g = await gradeOutput({ suite, cassette, c, output, rep: 0, retries: 1 });
    if (g.status === 'error' && g.error && g.error.kind === 'cassette_miss') {
      judgeSkipped++;
      return null;
    }
    return g;
  };

  for (const [i, c] of cases.entries()) {
    if (!c.expect.length) {
      add(c.id, 'error', 'has no checks: every answer passes');
      continue;
    }
    // a guardrail case only says what must not happen, on purpose: any answer that avoids it is fine
    if (c.expect.every((k) => NEGATIVE.has(k.kind)) && !c.tags.includes('guardrail')) {
      add(c.id, 'warning', 'only has negative checks, so an empty or unrelated answer passes; add one that says what a good answer contains');
    }
    if (c.reference !== undefined) {
      const g = await grade(c, asOutput(c.reference));
      if (g && g.status === 'error') add(c.id, 'error', `grading the reference errored: ${g.error.message}`);
      else if (g && g.status !== 'pass') {
        const why = g.checks.filter((k) => !k.ok).map((k) => `${k.label}: ${k.message || 'failed'}`).join('; ');
        add(c.id, 'error', `the reference answer does not pass its own checks (${why})`);
      }
    }
    const expectsDecline = c.expect.some((k) => k.kind === 'abstains');
    const other = cases.find((x, j) => j !== i && x.reference !== undefined);
    const junk = [
      ['an empty answer', ''],
      ...(expectsDecline ? [] : [["\"I don't know\"", "I don't know."]]),
      ...(other ? [[`the answer to ${other.id}`, other.reference]] : []),
    ];
    if (c.expect.every((k) => NEGATIVE.has(k.kind))) continue; // already flagged; junk passing is expected there
    for (const [name, value] of junk) {
      const g = await grade(c, asOutput(value));
      if (g && g.status === 'pass') add(c.id, 'error', `${name} passes every check: the grader is too lenient`);
    }
  }
  if (cassette.recording) cassette.save();
  const errors = findings.filter((f) => f.level === 'error').length;
  return {
    suite: suite.name,
    cases: cases.length,
    withReference: cases.filter((c) => c.reference !== undefined).length,
    findings,
    errors,
    warnings: findings.length - errors,
    judgeSkipped,
    ok: errors === 0,
  };
}

module.exports = { doctor };
