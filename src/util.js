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

/** JSON with object keys sorted at every level, so the same value always gives the same text. */
function canonical(value) {
  return JSON.stringify(sortKeys(value));
}

function sortKeys(value) {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value && typeof value === 'object' && !(value instanceof Date)) {
    const out = {};
    for (const key of Object.keys(value).sort()) {
      if (value[key] !== undefined) out[key] = sortKeys(value[key]);
    }
    return out;
  }
  if (typeof value === 'function') return `[function ${value.toString()}]`;
  return value;
}

/** A short, stable id for any JSON-like value. */
function hash(value, length = 16) {
  const text = typeof value === 'string' ? value : canonical(value);
  return crypto.createHash('sha256').update(text).digest('hex').slice(0, length);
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

/** True for errors worth another attempt: rate limits, overload and transient server errors. */
function isRetryable(err) {
  if (!err) return false;
  if (err.retryable === true) return true;
  if (err.retryable === false) return false;
  const status = err.status ?? err.statusCode;
  return typeof status === 'number' && RETRYABLE_STATUS.has(status);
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

module.exports = { ConfigError, closest, canonical, sortKeys, hash, pool, withTimeout, TimeoutError, retry, isRetryable, percentile, sum, show, sleep };
