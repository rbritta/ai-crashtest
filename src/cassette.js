'use strict';
// Cassettes: what the model said, recorded once and replayed after. A suite runs in one of five modes:
//   replay  (default) answers come from the cassette; a missing answer is an error, never a model call
//   record  calls the target and the judge, and saves what they said
//   fill    replays what is recorded and records only what is missing (a new case, a changed rubric)
//   live    calls them and saves nothing
//   off     the cassette is not used at all (targets that need no model)
// A recording is the measurement. A replay grades the recorded answers again: it needs no model or key
// and gives the same result every time, which is what CI needs, but it measures nothing new; a changed
// prompt changes the target's fingerprint, finds no recording and fails until it is recorded. What is
// recorded is stored as canonical JSON (sorted keys, no undefined), and recording hands back that same
// stored value, so a run grades exactly what a later replay of it will grade.

const fs = require('node:fs');
const path = require('node:path');
const { canonical } = require('./util');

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
    if (!MODES.includes(mode)) throw new Error(`unknown cassette mode "${mode}"; use ${MODES.join(', ')}`);
    this.file = file;
    this.mode = mode;
    this.entries = {};
    this.used = new Set();
    this.dirty = false;
    if (file && fs.existsSync(file)) {
      const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
      this.entries = doc.entries || {};
    }
  }

  get replaying() {
    return this.mode === 'replay';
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
   * `call()`, saved when recording or filling.
   * Resolves to `{ value, replayed }`.
   */
  async through(key, what, call) {
    if (this.mode === 'replay' || (this.mode === 'fill' && this.has(key))) {
      if (!this.has(key)) throw new CassetteMiss(what);
      this.used.add(key);
      return { value: this.entries[key].value, replayed: true };
    }
    const value = await call();
    if (this.recording) {
      const stored = value === undefined ? null : JSON.parse(canonical(value)); // what is replayed later
      this.entries[key] = { what, value: stored };
      this.used.add(key);
      this.dirty = true;
      return { value: stored, replayed: false };
    }
    return { value, replayed: false };
  }

  /** Writes the cassette when something was recorded. With `prune`, drops entries this run did not use. */
  save({ prune = false } = {}) {
    if (!this.file || (!this.dirty && !prune)) return false;
    if (prune) {
      for (const key of Object.keys(this.entries)) if (!this.used.has(key)) delete this.entries[key];
    }
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const sorted = Object.fromEntries(Object.keys(this.entries).sort().map((k) => [k, this.entries[k]]));
    const doc = { format: 'ai-crashtest-cassette', version: 1, entries: sorted };
    fs.writeFileSync(this.file, `${JSON.stringify(JSON.parse(canonical(doc)), null, 2)}\n`);
    this.dirty = false;
    return true;
  }
}

module.exports = { Cassette, CassetteMiss, MODES };
