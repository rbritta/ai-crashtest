'use strict';
// Suites, targets and cases: what a suite file declares, checked and filled with defaults.

const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { checks } = require('./checks');
const { hash } = require('./util');

const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$/;

/**
 * A target: the thing under test. `run(input, ctx)` returns the output (a string, or an object with
 * `text`, `data`, `toolCalls`, `usage`, `model`...). `fingerprint` is everything that decides its
 * behavior besides the input (model, prompt, tool definitions and the data they serve, settings;
 * functions in it count by their source text). A cassette answer is only replayed for the same
 * fingerprint, so a changed prompt is never scored with an old recording. A target that uses the
 * cassette must give one: the source of `run` alone misses a prompt or a model it imports.
 * `cassette: false` for targets that call no model.
 */
function defineTarget({ name, run, fingerprint, cassette = true, description } = {}) {
  if (typeof run !== 'function') throw new Error('a target needs run(input, ctx)');
  if (!name || !ID.test(name)) throw new Error(`a target needs a name made of letters, digits and . _ : - (got ${JSON.stringify(name)})`);
  return { name, run, fingerprint: fingerprint ?? { source: run.toString() }, fingerprinted: fingerprint !== undefined, cassette, description: description || '' };
}

function asTarget(value, fallbackName) {
  if (typeof value === 'function') return defineTarget({ name: fallbackName, run: value });
  if (value && typeof value.run === 'function') return value.fingerprint !== undefined && value.name ? value : defineTarget({ name: fallbackName, ...value });
  throw new Error(`target "${fallbackName}" must be a function or defineTarget({...})`);
}

/** A check written as data (in a JSONL corpus): `{ "check": "contains", "args": ["$89"], "forbidden": true }`. */
function checkFromSpec(spec) {
  if (spec && typeof spec.run === 'function') return spec;
  const name = spec && (spec.check || spec.type);
  if (!name || typeof checks[name] !== 'function' || name === 'check') {
    throw new Error(`unknown check ${JSON.stringify(name)}; data checks can be ${Object.keys(checks).filter((k) => k !== 'check').join(', ')}`);
  }
  const args = Array.isArray(spec.args) ? [...spec.args] : spec.args !== undefined ? [spec.args] : [];
  const extra = {};
  if (spec.forbidden) extra.forbidden = true;
  if (spec.label) extra.label = spec.label;
  if (Object.keys(extra).length) {
    const last = args.length && args[args.length - 1] && typeof args[args.length - 1] === 'object' && !Array.isArray(args[args.length - 1]) ? args.pop() : {};
    args.push({ ...last, ...extra });
  }
  if (name === 'matches' || name === 'notMatches') args[0] = new RegExp(args[0], spec.flags || 'i');
  return checks[name](...args);
}

function normalizeCase(raw, index) {
  if (!raw || typeof raw !== 'object') throw new Error(`case #${index + 1} is not an object`);
  const id = raw.id;
  if (!id || !ID.test(String(id))) throw new Error(`case #${index + 1} needs an id made of letters, digits and . _ : - (got ${JSON.stringify(id)})`);
  if (raw.input === undefined) throw new Error(`case ${id} has no input`);
  const expect = (raw.expect || []).map((c, i) => {
    try {
      return checkFromSpec(c);
    } catch (err) {
      throw new Error(`case ${id}, check #${i + 1}: ${err.message}`);
    }
  });
  return {
    id: String(id),
    input: raw.input,
    expect,
    reference: raw.reference,
    tags: Array.isArray(raw.tags) ? raw.tags.map(String) : raw.tags ? [String(raw.tags)] : [],
    confirmed: raw.confirmed !== false,
    note: raw.note || '',
    repeat: raw.repeat || null,
  };
}

/**
 * A suite: a name, the target(s) under test, the cases and, when any case has a judge check, a judge.
 * Paths (cassette, lock, runs) default to files next to the suite file.
 */
function defineSuite(def) {
  if (!def || typeof def !== 'object') throw new Error('defineSuite needs an object');
  if (!def.name || !ID.test(def.name)) throw new Error(`a suite needs a name made of letters, digits and . _ : - (got ${JSON.stringify(def.name)})`);
  const targets = {};
  if (def.targets) for (const [name, t] of Object.entries(def.targets)) targets[name] = asTarget(t, name);
  if (def.target) targets[def.target.name || 'default'] = asTarget(def.target, def.target.name || 'default');
  if (!Object.keys(targets).length) throw new Error(`suite ${def.name} has no target`);
  return {
    __suite: true,
    name: def.name,
    description: def.description || '',
    targets,
    judge: def.judge || null,
    abstain: typeof def.abstain === 'function' ? def.abstain : null,
    cases: def.cases,
    timeoutMs: def.timeoutMs ?? 120000,
    repeat: def.repeat ?? 1,
    concurrency: def.concurrency ?? 4,
    retries: def.retries ?? 3,
    retryDelayMs: def.retryDelayMs ?? 1000,
    cassette: def.cassette || null,
    lock: def.lock || null,
    runs: def.runs || null,
    dir: def.dir || null,
  };
}

/** Reads a JSONL file of cases (one JSON object per line; blank lines and lines starting with // are skipped). */
function loadCases(file) {
  const text = fs.readFileSync(file, 'utf8');
  const out = [];
  text.split(/\r?\n/).forEach((line, i) => {
    const s = line.trim();
    if (!s || s.startsWith('//')) return;
    try {
      out.push(JSON.parse(s));
    } catch (err) {
      throw new Error(`${path.basename(file)} line ${i + 1}: ${err.message}`);
    }
  });
  return out;
}

/** Resolves the cases (an array, a function, or a promise of either) into normalized cases with unique ids. */
async function resolveCases(suite) {
  let raw = suite.cases;
  if (typeof raw === 'function') raw = await raw();
  raw = await raw;
  // a path is a JSONL case file, relative to the suite's folder; an array may mix files and cases
  const fromFile = (item) => (typeof item === 'string' ? loadCases(path.resolve(suite.dir || process.cwd(), item)) : item);
  if (typeof raw === 'string') raw = fromFile(raw);
  if (!Array.isArray(raw)) throw new Error(`suite ${suite.name}: cases must be an array, a JSONL file path, or a function that returns one`);
  const cases = raw.map(fromFile).flat().map(normalizeCase);
  const seen = new Set();
  for (const c of cases) {
    if (seen.has(c.id)) throw new Error(`suite ${suite.name}: two cases have the id ${c.id}`);
    seen.add(c.id);
  }
  return cases;
}

/** Loads a suite file (CommonJS or ES module) that exports defineSuite(...) or a function returning it. */
async function loadSuite(file) {
  const abs = path.resolve(file);
  let mod;
  if (/\.mjs$/i.test(abs)) mod = await import(pathToFileURL(abs).href);
  else {
    try {
      mod = require(abs);
    } catch (err) {
      if (err.code !== 'ERR_REQUIRE_ESM') throw err;
      mod = await import(pathToFileURL(abs).href);
    }
  }
  let suite = mod && mod.default && !mod.__suite ? mod.default : mod;
  if (typeof suite === 'function') suite = await suite();
  if (!suite || !suite.__suite) throw new Error(`${file} does not export defineSuite(...)`);
  const dir = suite.dir || path.dirname(abs);
  return {
    ...suite,
    file: abs,
    dir,
    cassette: path.resolve(dir, suite.cassette || path.join('cassettes', `${suite.name}.json`)),
    lock: path.resolve(dir, suite.lock || `${suite.name}.lock.json`),
    runs: path.resolve(dir, suite.runs || path.join('.crashtest', 'runs')),
  };
}

/** The fingerprint of a target, short, for cassette keys and run files. */
const targetId = (target) => hash({ name: target.name, fingerprint: target.fingerprint });

module.exports = { defineSuite, defineTarget, loadSuite, loadCases, resolveCases, normalizeCase, checkFromSpec, targetId };
