'use strict';
// Cassettes: what the model said, recorded once and replayed after. A suite runs in one of five modes:
//   replay  (default) answers come from the cassette; a missing answer is an error, never a model call
//   record  calls the target and the judge, and saves what they said
//   fill    replays what is recorded and records only what is missing (a new case, a changed rubric)
//   live    calls them and saves nothing
//   off     the target is called directly, with no cassette (targets that need no model); a judge
//           still answers from the cassette only, so this mode never calls a model either
// A recording is the measurement. A replay grades the recorded answers again: it needs no model or key
// and gives the same result every time, which is what CI needs, but it measures nothing new; a changed
// prompt changes the target's fingerprint, finds no recording and fails until it is recorded. What is
// recorded is stored as canonical JSON (sorted keys, no undefined), and recording hands back that same
// stored value; a key is called at most once per run, so two tasks that share a key (the same input in
// two cases, the same output graded twice) get the same answer while recording, as they will on replay.
// A run grades exactly what a later replay of it will grade. Each entry keeps when it was recorded and how
// many times its key has been: recording the same version again until it looks right leaves a count that a
// report shows, and a diff in review.

const fs = require('node:fs');
const path = require('node:path');
const { canonical, ConfigError } = require('./util');

const MODES = ['replay', 'record', 'fill', 'live', 'off'];

class CassetteMiss extends Error {
  constructor(what) {
    super(`no recorded answer for ${what}; run with --record-missing to call the model for it and save the answer`);
    this.name = 'CassetteMiss';
    this.kind = 'cassette_miss';
  }
}

class Cassette {
  /** `file` may not exist yet; it is created on the first save. */
  constructor(file, { mode = 'replay' } = {}) {
    if (!MODES.includes(mode)) throw new ConfigError(`unknown mode "${mode}"; use ${MODES.join(', ')}`);
    this.file = file;
    this.mode = mode;
    this.entries = readEntries(file);
    this.used = new Set();
    this.recorded = new Set(); // keys this run recorded, the only ones a save writes over the file
    this.pending = new Map(); // key -> the call in flight, so a key is called once per run
    this.dirty = false;
  }

  /** True when answers only come from the file (the target too in replay; the judge only, in off). */
  get replaying() {
    return this.mode === 'replay' || this.mode === 'off';
  }

  /** True when this mode saves what it calls. */
  get recording() {
    return this.mode === 'record' || this.mode === 'fill';
  }

  has(key) {
    return Object.prototype.hasOwnProperty.call(this.entries, key);
  }

  /**
   * The answer for `key`: from the cassette when replaying (or filling, when it is there), else from
   * `call()`, saved when recording or filling. `check(value)` may throw to refuse an answer (a judge
   * reply with no verdict): a refused answer is not saved, so the next fill asks again.
   * Resolves to `{ value, replayed }`.
   */
  async through(key, what, call, { check } = {}) {
    if (this.replaying || (this.mode === 'fill' && this.has(key) && !this.recorded.has(key))) {
      if (!this.has(key)) throw new CassetteMiss(what);
      this.used.add(key);
      const e = this.entries[key];
      return { value: e.value, replayed: true, ...provenance(e) };
    }
    if (!this.pending.has(key)) this.pending.set(key, this.#call(key, what, call, check));
    return this.pending.get(key);
  }

  async #call(key, what, call, check) {
    const value = await call();
    if (!this.recording) {
      if (check) check(value);
      return { value, replayed: false };
    }
    const stored = value === undefined ? null : JSON.parse(canonical(value)); // what is replayed later
    if (check) check(stored);
    const before = this.entries[key];
    // an entry from before 0.4 has no count: it was recorded at least once
    const recordings = before ? (before.recordings || 1) + 1 : 1;
    this.entries[key] = { what, value: stored, recordedAt: new Date().toISOString(), recordings };
    this.used.add(key);
    this.recorded.add(key);
    this.dirty = true;
    return { value: stored, replayed: false, ...provenance(this.entries[key]) };
  }

  /**
   * Writes the cassette when something was recorded. The file is read again first and only this run's
   * recordings are written over it, so two runs recording different targets at once both keep theirs;
   * the write goes through a temporary file. With `prune`, drops every entry this run did not use,
   * except those `keep(entry)` holds on to.
   */
  save({ prune = false, keep = () => false } = {}) {
    if (!this.file || (!this.dirty && !prune)) return false;
    let entries;
    if (prune) entries = Object.fromEntries(Object.entries(this.entries).filter(([k, e]) => this.used.has(k) || keep(e)));
    else {
      entries = readEntries(this.file);
      for (const key of this.recorded) entries[key] = this.entries[key];
    }
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const sorted = Object.fromEntries(Object.keys(entries).sort().map((k) => [k, entries[k]]));
    const doc = { format: 'ai-crashtest-cassette', version: 1, entries: sorted };
    writeAtomic(this.file, `${JSON.stringify(JSON.parse(canonical(doc)), null, 2)}\n`);
    this.entries = sorted;
    this.dirty = false;
    return true;
  }
}

/** When an entry was recorded and how many times its key has been, as a run result keeps them. */
const provenance = (e) => (e.recordedAt ? { recordedAt: e.recordedAt, recordings: e.recordings || 1 } : {});

function readEntries(file) {
  if (!file || !fs.existsSync(file)) return {};
  const text = fs.readFileSync(file, 'utf8');
  try {
    return JSON.parse(text).entries || {};
  } catch (err) {
    throw Object.assign(new Error(`${file} is not a readable cassette (${err.message})`), { kind: 'config' });
  }
}

/** Writes through a temporary file and a rename, so a reader never sees half a cassette. */
function writeAtomic(file, text) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text);
  try {
    fs.renameSync(tmp, file);
  } catch (err) {
    // Windows refuses the rename while another program holds the file open; write in place instead
    fs.rmSync(tmp, { force: true });
    if (err.code !== 'EPERM' && err.code !== 'EBUSY' && err.code !== 'EACCES') throw err;
    fs.writeFileSync(file, text);
  }
}

module.exports = { Cassette, CassetteMiss, MODES };
