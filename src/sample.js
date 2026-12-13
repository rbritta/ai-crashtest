'use strict';
// Seeded sampling of everyday cases from a pool (production logs, past conversations). A suite built only
// from problems cannot tell a regression from a false alarm: it needs ordinary traffic too. A sampled case
// comes out `confirmed: false`: "nobody complained" is how it was picked, not proof that it is right, so
// it is scored only after someone reviews its expectations.

/** mulberry32: a small seeded generator, so the same seed gives the same sample. */
function generator(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffle(items, random) {
  const xs = [...items];
  for (let i = xs.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [xs[i], xs[j]] = [xs[j], xs[i]];
  }
  return xs;
}

/**
 * Draws `n` rows from `pool`. `by` (a field name or a function) stratifies the draw so every group keeps
 * its share; `seed` makes it repeatable. Rows get `confirmed: false` and, when missing, an id; fields
 * that are not case keys go under `meta`.
 */
function sampleCases(pool, { n, seed = 1, by = null } = {}) {
  const { CASE_KEYS } = require('./suite');
  if (!Array.isArray(pool)) throw new Error('sampleCases needs an array');
  const size = Math.min(n ?? pool.length, pool.length);
  const random = generator(seed);
  let picked;
  if (!by) picked = shuffle(pool, random).slice(0, size);
  else {
    const keyOf = typeof by === 'function' ? by : (row) => row[by];
    const groups = new Map();
    for (const row of pool) {
      const k = String(keyOf(row) ?? '');
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(row);
    }
    const keys = [...groups.keys()].sort();
    const shuffled = new Map(keys.map((k) => [k, shuffle(groups.get(k), random)]));
    const quota = new Map(keys.map((k) => [k, Math.floor((groups.get(k).length / pool.length) * size)]));
    let left = size - [...quota.values()].reduce((a, b) => a + b, 0);
    // the remainder goes to the groups with the largest fractional share, then by name
    const byRemainder = [...keys].sort((a, b) => {
      const fa = (groups.get(a).length / pool.length) * size - quota.get(a);
      const fb = (groups.get(b).length / pool.length) * size - quota.get(b);
      return fb - fa || a.localeCompare(b);
    });
    for (const k of byRemainder) {
      if (left <= 0) break;
      if (quota.get(k) < groups.get(k).length) {
        quota.set(k, quota.get(k) + 1);
        left--;
      }
    }
    picked = keys.flatMap((k) => shuffled.get(k).slice(0, quota.get(k)));
    picked = shuffle(picked, random);
  }
  // fields that are not case keys (the intent, the channel, the date) move under `meta`
  return picked.map((row, i) => {
    const meta = { ...(row.meta || {}) };
    const out = {};
    for (const [k, v] of Object.entries(row)) {
      if (k === 'meta') continue;
      if (CASE_KEYS.includes(k)) out[k] = v;
      else meta[k] = v;
    }
    return { id: row.id ?? `sample-${seed}-${i + 1}`, ...out, ...(Object.keys(meta).length ? { meta } : {}), confirmed: false };
  });
}

module.exports = { sampleCases, generator, shuffle };
