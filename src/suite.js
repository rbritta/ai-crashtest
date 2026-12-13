'use strict';
// Suites, targets and cases: what a suite file declares, checked and filled with defaults.

const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { checks } = require('./checks');
const { ConfigError, closest, hash } = require('./util');

const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$/;
/** The keys a case may have; anything else is refused, so a typo cannot drop a check or a flag. */
const CASE_KEYS = ['id', 'input', 'expect', 'reference', 'violations', 'tags', 'confirmed', 'note', 'repeat', 'meta'];
const SPEC_KEYS = ['check', 'type', 'args', 'forbidden', 'label', 'flags'];
// where each check takes its options; every other check takes them second, after its value
const OPTIONS_FIRST = new Set(['noPII', 'abstains']);

function refuseUnknown(obj, known, where) {
  for (const key of Object.keys(obj)) {
    if (known.includes(key)) continue;
    const near = closest(key, known);
    throw new ConfigError(`${where}: unknown key "${key}"${near ? ` (did you mean "${near}"?)` : ''}; the keys are ${known.join(', ')}`);
  }
}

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
  if (typeof run !== 'function') throw new ConfigError('a target needs run(input, ctx)');
  if (!name || !ID.test(name)) throw new ConfigError(`a target needs a name made of letters, digits and . _ : - (got ${JSON.stringify(name)})`);
  return { name, run, fingerprint: fingerprint ?? { source: run.toString() }, fingerprinted: fingerprint !== undefined, cassette, description: description || '' };
}

function asTarget(value, fallbackName) {
  if (typeof value === 'function') return defineTarget({ name: fallbackName, run: value });
  if (value && typeof value.run === 'function') return value.fingerprint !== undefined && value.name ? value : defineTarget({ name: fallbackName, ...value });
  throw new ConfigError(`target "${fallbackName}" must be a function or defineTarget({...})`);
}

/**
 * A check written as data (in a JSONL corpus): `{ "check": "contains", "args": ["$89"], "forbidden": true }`.
 * `args` are the check's arguments as in JavaScript; `forbidden` and `label` join its options.
 */
function checkFromSpec(spec) {
  if (spec && typeof spec.run === 'function') return spec;
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) throw new ConfigError('a check written as data is an object like {"check": "contains", "args": ["$89"]}');
  refuseUnknown(spec, SPEC_KEYS, 'check');
  const name = spec.check || spec.type;
  const names = Object.keys(checks).filter((k) => k !== 'check');
  if (!name || typeof checks[name] !== 'function' || name === 'check') {
    const near = name ? closest(String(name), names) : null;
    throw new ConfigError(`unknown check ${JSON.stringify(name)}${near ? ` (did you mean "${near}"?)` : ''}; data checks can be ${names.join(', ')}`);
  }
  const args = Array.isArray(spec.args) ? [...spec.args] : spec.args !== undefined ? [spec.args] : [];
  const extra = {};
  if (spec.forbidden !== undefined) extra.forbidden = !!spec.forbidden;
  if (spec.label !== undefined) extra.label = String(spec.label);
  if (Object.keys(extra).length) {
    const at = OPTIONS_FIRST.has(name) ? 0 : 1;
    const given = args[at];
    if (given !== undefined && (!given || typeof given !== 'object' || Array.isArray(given))) throw new ConfigError(`check ${name}: argument ${at + 1} holds its options and must be an object`);
    while (args.length < at) args.push(undefined);
    args[at] = { ...(given || {}), ...extra };
  }
  if (name === 'matches' || name === 'notMatches') args[0] = new RegExp(args[0], spec.flags || 'i');
  return checks[name](...args);
}

function normalizeCase(raw, index) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new ConfigError(`case #${index + 1} is not an object`);
  const id = raw.id;
  if (!id || !ID.test(String(id))) throw new ConfigError(`case #${index + 1} needs an id made of letters, digits and . _ : - (got ${JSON.stringify(id)})`);
  refuseUnknown(raw, CASE_KEYS, `case ${id}`);
  if (raw.input === undefined) throw new ConfigError(`case ${id} has no input`);
  if (!Array.isArray(raw.expect) || !raw.expect.length) throw new ConfigError(`case ${id} has no checks (expect), so every answer would pass`);
  if (raw.repeat != null && (!Number.isInteger(raw.repeat) || raw.repeat < 1)) throw new ConfigError(`case ${id}: repeat must be a whole number of at least 1`);
  const expect = raw.expect.map((c, i) => {
    try {
      return checkFromSpec(c);
    } catch (err) {
      throw new ConfigError(`case ${id}, check #${i + 1}: ${err.message}`);
    }
  });
  return {
    id: String(id),
    input: raw.input,
    expect,
    reference: raw.reference,
    ...(raw.violations !== undefined ? { violations: Array.isArray(raw.violations) ? raw.violations : [raw.violations] } : {}),
    tags: Array.isArray(raw.tags) ? raw.tags.map(String) : raw.tags ? [String(raw.tags)] : [],
    confirmed: raw.confirmed !== false,
    note: raw.note || '',
    repeat: raw.repeat || null,
    ...(raw.meta !== undefined ? { meta: raw.meta } : {}),
  };
}

function wholeNumber(value, name, min) {
  if (!Number.isInteger(value) || value < min) throw new ConfigError(`${name} must be a whole number of at least ${min} (got ${JSON.stringify(value)})`);
  return value;
}

/**
 * A suite: a name, the target(s) under test, the cases and, when any case has a judge check, a judge.
 * Paths (cassette, lock, runs) default to files next to the suite file.
 */
function defineSuite(def) {
  if (!def || typeof def !== 'object') throw new ConfigError('defineSuite needs an object');
  if (!def.name || !ID.test(def.name)) throw new ConfigError(`a suite needs a name made of letters, digits and . _ : - (got ${JSON.stringify(def.name)})`);
  const targets = {};
  if (def.targets) for (const [name, t] of Object.entries(def.targets)) targets[name] = asTarget(t, name);
  if (def.target) targets[def.target.name || 'default'] = asTarget(def.target, def.target.name || 'default');
  if (!Object.keys(targets).length) throw new ConfigError(`suite ${def.name} has no target`);
  return {
    __suite: true,
    name: def.name,
    description: def.description || '',
    targets,
    judge: def.judge || null,
    abstain: typeof def.abstain === 'function' ? def.abstain : null,
    cases: def.cases,
    timeoutMs: def.timeoutMs ?? 120000,
    repeat: wholeNumber(def.repeat ?? 1, 'repeat', 1),
    concurrency: wholeNumber(def.concurrency ?? 4, 'concurrency', 1),
    retries: wholeNumber(def.retries ?? 2, 'retries', 0), // retries after the first attempt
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
      throw new ConfigError(`${path.basename(file)} line ${i + 1}: ${err.message}`);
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
  if (!Array.isArray(raw)) throw new ConfigError(`suite ${suite.name}: cases must be an array, a JSONL file path, or a function that returns one`);
  const cases = raw.map(fromFile).flat().map(normalizeCase);
  const seen = new Set();
  for (const c of cases) {
    if (seen.has(c.id)) throw new ConfigError(`suite ${suite.name}: two cases have the id ${c.id}`);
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
      // an ES module: require() refuses it (ERR_REQUIRE_ESM), or, on Node 22.12 and later, refuses it
      // only when it awaits at the top level (ERR_REQUIRE_ASYNC_MODULE)
      if (err.code !== 'ERR_REQUIRE_ESM' && err.code !== 'ERR_REQUIRE_ASYNC_MODULE') throw err;
      mod = await import(pathToFileURL(abs).href);
    }
  }
  let suite = mod && mod.default && !mod.__suite ? mod.default : mod;
  if (typeof suite === 'function') suite = await suite();
  if (!suite || !suite.__suite) throw new ConfigError(`${file} does not export defineSuite(...)`);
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

module.exports = { defineSuite, defineTarget, loadSuite, loadCases, resolveCases, normalizeCase, checkFromSpec, targetId, CASE_KEYS };
