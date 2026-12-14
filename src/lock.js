'use strict';
// Locked cases: once a case's expectations are reviewed, its fingerprint goes into the lock file, and a
// run refuses to score a case whose input or expectations changed afterwards. Changing a gold answer is
// then a visible act (`ai-crashtest lock`, a diff in review), never a quiet edit that moves the score. The
// lock also holds what grades every case, the suite's abstain rule and its judge, and with --strict-lock a
// locked case that is gone or no longer confirmed stops the run: deleting a case is an edit like any other.

const fs = require('node:fs');
const path = require('node:path');
const { hash, fnSource } = require('./util');

/** The fingerprint of what a case asks and what counts as right. */
function caseFingerprint(c) {
  return hash({
    input: c.input,
    expect: c.expect.map((k) => ({ kind: k.kind, spec: k.spec, forbidden: k.forbidden })),
    reference: c.reference === undefined ? null : c.reference,
  });
}

/** The judge's identity: its fingerprint, or the source of ask() for a judge without one. */
const judgeId = (judge) => (judge ? hash(judge.fingerprint != null ? judge.fingerprint : fnSource(judge.ask)) : null);

/** The fingerprint of the suite-wide grading rules: the abstain rule and the judge. */
const gradingFingerprint = ({ abstain, judge } = {}) => ({ abstain: typeof abstain === 'function' ? hash(fnSource(abstain)) : null, judge: judgeId(judge) });

/**
 * What grades one case: its checks, its reference answer, the abstain rule and, when it has a judge check,
 * the judge. Two runs of a case with different graders cannot be compared: the score moved because the
 * ruler did.
 */
function graderFingerprint(c, suite = {}) {
  const g = gradingFingerprint(suite);
  return hash({
    expect: c.expect.map((k) => ({ kind: k.kind, spec: k.spec, forbidden: k.forbidden })),
    reference: c.reference === undefined ? null : c.reference,
    abstain: g.abstain,
    judge: c.expect.some((k) => k.kind === 'judge') ? g.judge : null,
  });
}

function readLock(file) {
  if (!file || !fs.existsSync(file)) return null;
  let doc;
  try {
    doc = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    throw Object.assign(new Error(`${file} is not a readable lock file (${err.message})`), { kind: 'config' });
  }
  return { cases: doc.cases || {}, grading: doc.grading || null };
}

/**
 * Compares the cases with the lock. Lists of ids: `changed` (expectations edited), `unlocked` (confirmed
 * but never locked), `removed` (locked, now gone), `withdrawn` (locked, now `confirmed: false`), and
 * `grading`: 'same', 'changed', or 'unlocked' for a lock written before the abstain rule or the judge was
 * locked; `gradingParts` says it for each of the two.
 * Pass every case of the suite: a case left out would count as removed.
 */
function checkLock(cases, file, suite = {}) {
  const lock = readLock(file);
  if (!lock) return { present: false, changed: [], unlocked: [], removed: [], withdrawn: [], grading: 'unlocked', gradingParts: { abstain: 'unlocked', judge: 'unlocked' } };
  const locked = lock.cases;
  const ids = new Set(cases.map((c) => c.id));
  const changed = [];
  const unlocked = [];
  const withdrawn = [];
  for (const c of cases) {
    const has = Object.hasOwn(locked, c.id);
    if (!c.confirmed) {
      if (has) withdrawn.push(c.id);
    } else if (!has) unlocked.push(c.id);
    else if (locked[c.id] !== caseFingerprint(c)) changed.push(c.id);
  }
  const removed = Object.keys(locked).filter((id) => !ids.has(id));
  const now = gradingFingerprint(suite);
  const was = lock.grading || {};
  const gradingParts = Object.fromEntries(Object.keys(now).map((k) => [k, !Object.hasOwn(was, k) ? 'unlocked' : was[k] === now[k] ? 'same' : 'changed']));
  const parts = Object.values(gradingParts);
  const grading = parts.includes('changed') ? 'changed' : parts.includes('unlocked') ? 'unlocked' : 'same';
  return { present: true, changed, unlocked, removed, withdrawn, grading, gradingParts };
}

/**
 * Writes the lock for these cases (confirmed cases only: an unreviewed case is not gold yet). Returns how
 * many. The cases may be as resolveCases() returns them or as written in the suite: a case is confirmed
 * unless it says `confirmed: false`.
 */
function writeLock(suiteName, cases, file, suite = {}) {
  const { normalizeCase } = require('./suite');
  const entries = {};
  const resolved = cases.map((c, i) => (c && typeof c.confirmed === 'boolean' && Array.isArray(c.expect) && c.expect.every((k) => k && typeof k.run === 'function') ? c : normalizeCase(c, i)));
  for (const c of resolved.sort((a, b) => a.id.localeCompare(b.id))) {
    if (c.confirmed) entries[c.id] = caseFingerprint(c);
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const doc = { format: 'ai-crashtest-lock', version: 3, suite: suiteName, grading: gradingFingerprint(suite), cases: entries };
  fs.writeFileSync(file, `${JSON.stringify(doc, null, 2)}\n`);
  return Object.keys(entries).length;
}

module.exports = { caseFingerprint, gradingFingerprint, graderFingerprint, judgeId, checkLock, writeLock, readLock };
