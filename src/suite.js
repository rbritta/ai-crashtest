'use strict';
// Suites, targets and cases: what a suite file declares, checked and filled with defaults.

const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { checks } = require('./checks');
const { ConfigError, closest, hash, fnSource, plainFingerprint } = require('./util');

const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$/;
// a suite's name becomes file names (its cassette and lock), so no ':', which Windows reads as a stream
const SUITE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
const SUITE_KEYS = ['name', 'description', 'target', 'targets', 'cases', 'judge', 'abstain', 'timeoutMs', 'repeat', 'concurrency', 'retries', 'retryDelayMs', 'cassette', 'lock', 'runs', 'dir'];
const TARGET_KEYS = ['name', 'run', 'fingerprint', 'cassette', 'description'];
/** The keys a case may have; anything else is refused, so a typo cannot drop a check or a flag. */
const CASE_KEYS = ['id', 'input', 'expect', 'reference', 'violations', 'tags', 'confirmed', 'note', 'repeat', 'meta'];
const SPEC_KEYS = ['check', 'type', 'args', 'forbidden', 'label', 'flags'];
// where each check takes its options; every other check takes them second, after its value
const OPTIONS_FIRST = new Set(['noPII', 'abstains', 'answers']);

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
function defineTarget(def = {}) {
  if (!def || typeof def !== 'object' || Array.isArray(def)) throw new ConfigError('defineTarget needs an object');
  const { name, run, fingerprint, cassette = true, description } = def;
  refuseUnknown(def, TARGET_KEYS, `target ${name || '(unnamed)'}`);
  if (typeof run !== 'function') throw new ConfigError('a target needs run(input, ctx)');
  if (!name || !ID.test(name)) throw new ConfigError(`a target needs a name made of letters, digits and . _ : - (got ${JSON.stringify(name)})`);
  if (typeof cassette !== 'boolean') throw new ConfigError(`target ${name}: cassette is true or false`);
  if (fingerprint !== undefined) plainFingerprint(fingerprint, `target ${name}`);
  return { name, run, fingerprint: fingerprint ?? { source: fnSource(run) }, fingerprinted: fingerprint !== undefined, cassette, description: description || '' };
}

function asTarget(value, fallbackName) {
  if (typeof value === 'function') return defineTarget({ name: fallbackName, run: value });
  if (value && typeof value === 'object' && 'fingerprinted' in value && typeof value.run === 'function') return value; // made by defineTarget
  if (value && typeof value === 'object' && typeof value.run === 'function') return defineTarget({ name: fallbackName, ...value });
  throw new ConfigError(`target "${fallbackName}" must be a function or defineTarget({...})`);
}

/** The suite's judge, checked: it answers through ask(), and a recorded judge says what decides its verdicts. */
function asJudge(judge, suiteName) {
  if (judge == null) return null;
  if (typeof judge !== 'object' || typeof judge.ask !== 'function') {
    throw new ConfigError(`suite ${suiteName}: the judge must be an object with ask(), such as judges.anthropic({...}) or judges.custom(fn)`);
  }
  if (judge.cassette !== undefined && typeof judge.cassette !== 'boolean') throw new ConfigError(`suite ${suiteName}: the judge's cassette is true or false`);
  if (judge.cassette !== false) {
    if (judge.fingerprint == null) {
      throw new ConfigError(`suite ${suiteName}: the judge has no fingerprint, so a changed judge would keep replaying old verdicts; give it fingerprint: { model, ... }, or use judges.custom(fn)`);
    }
    plainFingerprint(judge.fingerprint, `suite ${suiteName}, judge`);
  }
  return judge;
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
  if (!name || typeof name !== 'string' || !Object.hasOwn(checks, name) || name === 'check') {
    const near = name ? closest(String(name), names) : null;
    throw new ConfigError(`unknown check ${JSON.stringify(name)}${near ? ` (did you mean "${near}"?)` : ''}; data checks can be ${names.join(', ')}`);
  }
  const args = Array.isArray(spec.args) ? [...spec.args] : spec.args !== undefined ? [spec.args] : [];
  const extra = {};
  if (spec.forbidden !== undefined) {
    // "false" in quotes is a string, and a string is true: only a real true or false is taken
    if (typeof spec.forbidden !== 'boolean') throw new ConfigError(`check ${name}: forbidden is true or false, without quotes (got ${JSON.stringify(spec.forbidden)})`);
    extra.forbidden = spec.forbidden;
  }
  if (spec.label !== undefined) extra.label = String(spec.label);
  if (spec.flags !== undefined && name !== 'matches' && name !== 'notMatches') throw new ConfigError(`check ${name}: flags is only for matches and notMatches`);
  if (Object.keys(extra).length) {
    const at = OPTIONS_FIRST.has(name) ? 0 : 1;
    const given = args[at];
    if (given !== undefined && (!given || typeof given !== 'object' || Array.isArray(given))) throw new ConfigError(`check ${name}: argument ${at + 1} holds its options and must be an object`);
    while (args.length < at) args.push(undefined);
    args[at] = { ...(given || {}), ...extra };
  }
  if (name === 'matches' || name === 'notMatches') {
    if (typeof args[0] !== 'string') throw new ConfigError(`check ${name}: args holds the pattern as a string`);
    if (/^\/.+\/[a-z]*$/.test(args[0])) throw new ConfigError(`check ${name}: write the pattern without slashes ("${args[0].replace(/^\/|\/[a-z]*$/g, '')}") and its flags in "flags"`);
    if (spec.flags !== undefined && (typeof spec.flags !== 'string' || !/^[dgimsuyv]*$/.test(spec.flags))) throw new ConfigError(`check ${name}: flags is a string of RegExp flags, like "i"`);
    args[0] = new RegExp(args[0], spec.flags ?? 'i');
  }
  return checks[name](...args);
}

function normalizeCase(raw, index) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new ConfigError(`case #${index + 1} is not an object`);
  const id = raw.id;
  if (!id || !ID.test(String(id))) throw new ConfigError(`case #${index + 1} needs an id made of letters, digits and . _ : - (got ${JSON.stringify(id)})`);
  refuseUnknown(raw, CASE_KEYS, `case ${id}`);
  if (raw.input === undefined) throw new ConfigError(`case ${id} has no input`);
  // a case still being written (confirmed: false, as `ai-crashtest sample` writes them) may have no checks yet: runs skip it
  const draft = raw.confirmed === false && (raw.expect === undefined || (Array.isArray(raw.expect) && !raw.expect.length));
  if (!draft && (!Array.isArray(raw.expect) || !raw.expect.length)) {
    throw new ConfigError(`case ${id} has no checks (expect), so every answer would pass; a case still being written can say confirmed: false`);
  }
  if (raw.repeat != null && (!Number.isInteger(raw.repeat) || raw.repeat < 1)) throw new ConfigError(`case ${id}: repeat must be a whole number of at least 1`);
  const expect = (raw.expect || []).map((c, i) => {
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
  if (!def.name || !SUITE_NAME.test(def.name)) throw new ConfigError(`a suite needs a name made of letters, digits and . _ - (got ${JSON.stringify(def.name)})`);
  refuseUnknown(def, SUITE_KEYS, `suite ${def.name}`);
  if (def.abstain != null && typeof def.abstain !== 'function') throw new ConfigError(`suite ${def.name}: abstain is a function of the output`);
  const timeoutMs = def.timeoutMs ?? 120000;
  if (typeof timeoutMs !== 'number' || !(timeoutMs > 0)) throw new ConfigError(`suite ${def.name}: timeoutMs must be a number of milliseconds above 0, or Infinity (got ${JSON.stringify(def.timeoutMs)})`);
  const retryDelayMs = def.retryDelayMs ?? 1000;
  if (typeof retryDelayMs !== 'number' || !Number.isFinite(retryDelayMs) || retryDelayMs < 0) throw new ConfigError(`suite ${def.name}: retryDelayMs must be a number of milliseconds, 0 or more (got ${JSON.stringify(def.retryDelayMs)})`);
  const targets = {};
  if (def.targets) for (const [name, t] of Object.entries(def.targets)) targets[name] = asTarget(t, name);
  if (def.target) targets[def.target.name || 'default'] = asTarget(def.target, def.target.name || 'default');
  if (!Object.keys(targets).length) throw new ConfigError(`suite ${def.name} has no target`);
  return {
    __suite: true,
    name: def.name,
    description: def.description || '',
    targets,
    judge: asJudge(def.judge, def.name),
    abstain: typeof def.abstain === 'function' ? def.abstain : null,
    cases: def.cases,
    timeoutMs,
    repeat: wholeNumber(def.repeat ?? 1, 'repeat', 1),
    concurrency: wholeNumber(def.concurrency ?? 4, 'concurrency', 1),
    retries: wholeNumber(def.retries ?? 2, 'retries', 0), // retries after the first attempt
    retryDelayMs,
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
  if (!fs.existsSync(abs)) throw new ConfigError(`${file} does not exist`);
  let mod;
  let suite;
  try {
    if (/\.m[jt]s$/i.test(abs)) mod = await import(pathToFileURL(abs).href);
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
    suite = mod && mod.default && !mod.__suite ? mod.default : mod;
    if (typeof suite === 'function') suite = await suite();
  } catch (err) {
    throw loadError(err, file, abs);
  }
  if (!suite || !suite.__suite) throw new ConfigError(`${file} does not export defineSuite(...)`);
  return { ...withPaths(suite, suite.dir || path.dirname(abs)), file: abs };
}

/**
 * The suite with its folder and files resolved: the cassette, lock and runs folder default to places in
 * `dir`, the suite file's folder when it was loaded from one. A suite made with defineSuite() and handed
 * to runSuite() directly has no file: its `dir`, or else the working directory, takes that place.
 */
function withPaths(suite, dir = suite.dir || process.cwd()) {
  return {
    ...suite,
    dir,
    cassette: path.resolve(dir, suite.cassette || path.join('cassettes', `${suite.name}.json`)),
    lock: path.resolve(dir, suite.lock || `${suite.name}.lock.json`),
    runs: path.resolve(dir, suite.runs || path.join('.crashtest', 'runs')),
  };
}

/**
 * Whatever went wrong loading a suite file, as a ConfigError that names the file and, when the error
 * came from it, the line: a syntax error, an exception at load, a module it requires that is missing.
 */
function loadError(err, file, abs) {
  const stack = String((err && err.stack) || '');
  const url = pathToFileURL(abs).href;
  let line = null;
  // a syntax error starts its stack with "<file>:<line>"; a thrown error has the file in a frame
  const head = stack.split('\n')[0];
  if (head.startsWith(`${abs}:`) || head.startsWith(`${url}:`)) line = head.slice(head.lastIndexOf(':') + 1);
  else {
    const esc = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const m = new RegExp(`(?:${esc(abs)}|${esc(url)}):(\\d+):\\d+`).exec(stack);
    if (m) line = m[1];
  }
  const where = line && /^\d+$/.test(line) ? `${file}:${line}` : file;
  const message = String((err && err.message) || err);
  const wrapped = new ConfigError(message.includes(file) || message.includes(abs) ? message : `${where}: ${message}`);
  if (line && !wrapped.message.includes(where)) wrapped.message = `${where}: ${message}`;
  wrapped.cause = err;
  wrapped.stack = `${wrapped.name}: ${wrapped.message}\n${stack}`;
  return wrapped;
}

/** The fingerprint of a target, short, for cassette keys and run files. */
const targetId = (target) => hash({ name: target.name, fingerprint: target.fingerprint });

module.exports = { defineSuite, defineTarget, loadSuite, withPaths, loadCases, resolveCases, normalizeCase, checkFromSpec, targetId, CASE_KEYS };
