'use strict';
// Locked cases: once a case's expectations are reviewed, its fingerprint goes into the lock file, and a
// run refuses to score a case whose input or expectations changed afterwards. Changing a gold answer is
// then a visible act (`crashtest lock`, a diff in review), never a quiet edit that moves the score.

const fs = require('node:fs');
const path = require('node:path');
const { hash } = require('./util');

/** The fingerprint of what a case asks and what counts as right. */
function caseFingerprint(c) {
  return hash({
    input: c.input,
    expect: c.expect.map((k) => ({ kind: k.kind, spec: k.spec, forbidden: k.forbidden })),
    reference: c.reference === undefined ? null : c.reference,
  });
}

function readLock(file) {
  if (!file || !fs.existsSync(file)) return null;
  const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
  return doc.cases || {};
}

/** Compares the cases with the lock: `{ present, changed, unlocked, removed }` (lists of ids). */
function checkLock(cases, file) {
  const locked = readLock(file);
  if (!locked) return { present: false, changed: [], unlocked: [], removed: [] };
  const ids = new Set(cases.map((c) => c.id));
  const changed = [];
  const unlocked = [];
  for (const c of cases) {
    if (!(c.id in locked)) unlocked.push(c.id);
    else if (locked[c.id] !== caseFingerprint(c)) changed.push(c.id);
  }
  const removed = Object.keys(locked).filter((id) => !ids.has(id));
  return { present: true, changed, unlocked, removed };
}

/** Writes the lock for these cases (confirmed cases only: an unreviewed case is not gold yet). */
function writeLock(suiteName, cases, file) {
  const entries = {};
  for (const c of [...cases].sort((a, b) => a.id.localeCompare(b.id))) {
    if (c.confirmed) entries[c.id] = caseFingerprint(c);
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify({ format: 'ai-crashtest-lock', version: 1, suite: suiteName, cases: entries }, null, 2)}\n`);
  return Object.keys(entries).length;
}

module.exports = { caseFingerprint, checkLock, writeLock, readLock };
