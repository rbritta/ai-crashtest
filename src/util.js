'use strict';
// Small helpers shared by the modules: stable JSON, hashing, a concurrency pool, timeouts and retries.

const crypto = require('node:crypto');

/** A mistake in the suite, the cases or the command line: the CLI exits 2 on it, never 1. */
class ConfigError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ConfigError';
    this.kind = 'config';
  }
}

/** The closest of `known` to a misspelled `name` (edit distance 2 or less), for "did you mean". */
function closest(name, known) {
  const d = (a, b) => {
    const row = Array.from({ length: b.length + 1 }, (_, j) => j);
    for (let i = 1; i <= a.length; i++) {
      let prev = row[0];
      row[0] = i;
      for (let j = 1; j <= b.length; j++) {
        const here = row[j];
        row[j] = Math.min(row[j] + 1, row[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
        prev = here;
      }
    }
    return row[b.length];
  };
  let best = null;
  for (const k of known) if (d(name, k) <= 2 && (!best || d(name, k) < d(name, best))) best = k;
  return best;
}

/** A function's source text with \r\n made \n, so a checkout with CRLF line endings fingerprints the same. */
const fnSource = (fn) => fn.toString().replace(/\r\n?/g, '\n');

/** JSON with object keys sorted at every level, so the same value always gives the same text. */
function canonical(value) {
  return JSON.stringify(sortKeys(value));
}

const byText = (a, b) => {
  const x = JSON.stringify(a);
  const y = JSON.stringify(b);
  return x < y ? -1 : x > y ? 1 : 0;
};

/**
 * The value with object keys sorted at every level and undefined dropped, as JSON would keep it. A
 * function becomes its source text and a RegExp its source and flags. With `strict` (what `hash` uses),
 * a Set, a Map and bytes count by their content and an object made by a class carries its class name,
 * so a fingerprint never reads two different values as the same `{}`.
 */
function sortKeys(value, strict = false) {
  if (Array.isArray(value)) return value.map((v) => sortKeys(v, strict));
  if (typeof value === 'function') return `[function ${fnSource(value)}]`;
  if (!value || typeof value !== 'object' || value instanceof Date) return value;
  if (value instanceof RegExp) return { $regex: value.source, flags: value.flags };
  const out = {};
  if (strict) {
    if (value instanceof Set) return { $set: [...value].map((v) => sortKeys(v, true)).sort(byText) };
    if (value instanceof Map) return { $map: [...value].map(([k, v]) => [sortKeys(k, true), sortKeys(v, true)]).sort(byText) };
    if (ArrayBuffer.isView(value)) return { $bytes: Buffer.from(value.buffer, value.byteOffset, value.byteLength).toString('hex') };
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) out.$class = (value.constructor && value.constructor.name) || '(anonymous)';
  }
  for (const key of Object.keys(value).sort()) {
    if (value[key] !== undefined) out[key] = sortKeys(value[key], strict);
  }
  return out;
}

/** A short, stable id for any JSON-like value; Sets, Maps, RegExps and functions count by their content. */
function hash(value, length = 16) {
  const text = typeof value === 'string' ? value : JSON.stringify(sortKeys(value, true));
  return crypto.createHash('sha256').update(text).digest('hex').slice(0, length);
}

/**
 * Refuses, with a ConfigError, a fingerprint whose content a hash cannot read: an object made by a class
 * (its private fields and getters are invisible), or a value that contains itself. `where` names it.
 */
function plainFingerprint(value, where) {
  const seen = new Set();
  const walk = (v, at) => {
    if (!v || typeof v !== 'object' || v instanceof Date || v instanceof RegExp || ArrayBuffer.isView(v)) return;
    if (seen.has(v)) throw new ConfigError(`${where}: ${at} contains itself; a fingerprint must be plain data`);
    seen.add(v);
    if (v instanceof Set) [...v].forEach((x, i) => walk(x, `${at}[${i}]`));
    else if (v instanceof Map) [...v].forEach(([k, x]) => walk(x, `${at}[${String(k)}]`));
    else if (Array.isArray(v)) v.forEach((x, i) => walk(x, `${at}[${i}]`));
    else {
      const proto = Object.getPrototypeOf(v);
      if (proto !== Object.prototype && proto !== null) {
        const name = (v.constructor && v.constructor.name) || 'class';
        throw new ConfigError(`${where}: ${at} is a ${name} object, whose content a fingerprint cannot read; put plain values there (the settings it holds, or fingerprintFiles() of its source)`);
      }
      for (const [k, x] of Object.entries(v)) walk(x, `${at}.${k}`);
    }
    seen.delete(v);
  };
  walk(value, 'fingerprint');
  return value;
}

/**
 * The content of the files at `paths` (files or folders, walked; node_modules and names starting with a
 * dot are skipped) as one short hash, for a target's fingerprint: put the agent's own source files in it,
 * and editing any of them asks for new recordings. Paths count relative to the folder they share, and
 * \r\n counts as \n, so the hash is the same on every machine and checkout. Keep the cassette out of it.
 */
function fingerprintFiles(paths) {
  const fs = require('node:fs');
  const path = require('node:path');
  const list = (Array.isArray(paths) ? paths : [paths]).map((p) => path.resolve(String(p)));
  if (!list.length) throw new ConfigError('fingerprintFiles needs at least one path');
  const files = [];
  const visit = (p) => {
    let stat;
    try {
      stat = fs.statSync(p);
    } catch {
      throw new ConfigError(`fingerprintFiles: ${p} does not exist`);
    }
    if (stat.isDirectory()) {
      for (const name of fs.readdirSync(p).sort()) {
        if (name === 'node_modules' || name.startsWith('.')) continue;
        visit(path.join(p, name));
      }
    } else if (stat.isFile()) files.push(p);
  };
  list.forEach(visit);
  if (!files.length) throw new ConfigError(`fingerprintFiles: no files under ${list.join(', ')}`);
  let base = path.dirname(files[0]);
  const under = (dir) => files.every((f) => f.startsWith(dir.endsWith(path.sep) ? dir : dir + path.sep));
  while (!under(base) && path.dirname(base) !== base) base = path.dirname(base);
  const entries = [...new Set(files)].map((f) => {
    const bytes = fs.readFileSync(f);
    const text = bytes.includes(0) ? bytes.toString('hex') : bytes.toString('utf8').replace(/\r\n?/g, '\n');
    return [path.relative(base, f).split(path.sep).join('/'), crypto.createHash('sha256').update(text).digest('hex')];
  });
  return hash(entries.sort(byText));
}

/** Runs `worker(item, index)` over `items`, at most `limit` at a time; results keep the input order. */
async function pool(items, limit, worker) {
  const results = new Array(items.length);
  let next = 0;
  const lanes = Array.from({ length: Math.max(1, Math.min(limit || 1, items.length)) }, async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await worker(items[i], i);
    }
  });
  await Promise.all(lanes);
  return results;
}

class TimeoutError extends Error {
  constructor(ms) {
    super(`timed out after ${ms} ms`);
    this.name = 'TimeoutError';
    this.kind = 'timeout';
  }
}

/**
 * Runs `fn(signal)` with a hard wall-clock ceiling. When the ceiling is reached the signal aborts and
 * the promise rejects with a TimeoutError, whether or not `fn` honors the signal.
 */
async function withTimeout(ms, fn) {
  if (!ms || ms === Infinity) return fn(new AbortController().signal);
  const controller = new AbortController();
  let timer;
  const ceiling = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const err = new TimeoutError(ms);
      controller.abort(err);
      reject(err);
    }, ms);
  });
  try {
    return await Promise.race([fn(controller.signal), ceiling]);
  } finally {
    clearTimeout(timer);
  }
}

const RETRYABLE_STATUS = new Set([408, 409, 429, 500, 502, 503, 504, 529]);

// a connection that dropped or never opened: Node's codes, and the SDK's error for it
const NETWORK_CODES = new Set(['ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'EPIPE', 'EAI_AGAIN', 'ENETUNREACH', 'EHOSTUNREACH', 'ENOTFOUND', 'UND_ERR_SOCKET', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT']);
const NETWORK_NAMES = new Set(['APIConnectionError', 'APIConnectionTimeoutError', 'FetchError']);

/** True for errors worth another attempt: rate limits, overload, transient server errors and the network. */
function isRetryable(err) {
  if (!err) return false;
  if (err.retryable === true) return true;
  if (err.retryable === false) return false;
  const status = err.status ?? err.statusCode;
  if (typeof status === 'number') return RETRYABLE_STATUS.has(status);
  // fetch() fails with "fetch failed" and the socket's error as its cause
  for (let e = err, depth = 0; e && depth < 4; e = e.cause, depth++) {
    if (NETWORK_CODES.has(e.code) || NETWORK_NAMES.has(e.name) || NETWORK_NAMES.has(e.constructor && e.constructor.name)) return true;
    if (depth === 0 && e.name === 'TypeError' && e.message === 'fetch failed') return true;
  }
  return false;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Calls `fn(attempt)` until it succeeds or the attempts run out (at least one), waiting with jittered
 * exponential backoff between retryable failures. Resolves to `{ value, attempts }` so callers can record
 * how many it took. Whatever `fn` throws comes out as an Error, with `attempts` on it.
 */
async function retry(fn, { attempts = 3, baseMs = 1000, maxMs = 30000, shouldRetry = isRetryable, wait = sleep } = {}) {
  const total = Math.max(1, Math.floor(attempts) || 1);
  for (let attempt = 1; ; attempt++) {
    try {
      return { value: await fn(attempt), attempts: attempt };
    } catch (thrown) {
      const err = thrown instanceof Error ? thrown : Object.assign(new Error(String(thrown)), { thrown });
      if (attempt >= total || !shouldRetry(err)) {
        err.attempts = attempt;
        throw err;
      }
      const ceiling = Math.min(maxMs, baseMs * 2 ** (attempt - 1));
      await wait(Math.round(ceiling / 2 + Math.random() * (ceiling / 2)));
    }
  }
}

/** Percentile of a numeric list (nearest-rank on the sorted values); null for an empty list. */
function percentile(values, p) {
  const xs = values.filter((v) => typeof v === 'number' && Number.isFinite(v)).sort((a, b) => a - b);
  if (!xs.length) return null;
  const rank = Math.min(xs.length - 1, Math.max(0, Math.ceil((p / 100) * xs.length) - 1));
  return xs[rank];
}

const sum = (values) => values.reduce((total, v) => total + (Number.isFinite(v) ? v : 0), 0);

/** Text for a value of unknown shape, for messages and judge prompts. */
function show(value) {
  if (value == null) return '';
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

/**
 * Text on one line, with no control characters: the agent's words in a report must not start a line the
 * CI log reads as a command (::error ...), nor carry an escape sequence that repaints the terminal.
 */
// eslint-disable-next-line no-control-regex -- control characters are what this removes
const oneLine = (s) => String(s ?? '').replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ');

module.exports = { ConfigError, closest, canonical, sortKeys, hash, fnSource, plainFingerprint, fingerprintFiles, pool, withTimeout, TimeoutError, retry, isRetryable, percentile, sum, show, sleep, oneLine };
