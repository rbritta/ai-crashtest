'use strict';
// Intervals, so a number comes with how much it can be trusted.

/** Wilson score interval for a proportion (95% by default). */
function wilson(successes, n, z = 1.96) {
  if (!n) return { low: null, high: null };
  const p = successes / n;
  const z2 = z * z;
  const center = (p + z2 / (2 * n)) / (1 + z2 / n);
  const half = (z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / (1 + z2 / n);
  return { low: Math.max(0, center - half), high: Math.min(1, center + half) };
}

/**
 * Mean of paired differences with a 95% interval (normal approximation). For two runs of the same cases,
 * this is the change in pass rate and whether it is larger than the run-to-run noise.
 */
function pairedDiff(diffs, z = 1.96) {
  const n = diffs.length;
  if (!n) return { mean: null, low: null, high: null, n: 0 };
  const mean = diffs.reduce((a, b) => a + b, 0) / n;
  if (n < 2) return { mean, low: null, high: null, n };
  const variance = diffs.reduce((a, d) => a + (d - mean) ** 2, 0) / (n - 1);
  const half = z * Math.sqrt(variance / n);
  return { mean, low: mean - half, high: mean + half, n };
}

/** Cohen's kappa for two raters over the same items (labels compared with ===). */
function cohenKappa(pairs) {
  const n = pairs.length;
  if (!n) return null;
  const labels = [...new Set(pairs.flatMap(([a, b]) => [a, b]))];
  const observed = pairs.filter(([a, b]) => a === b).length / n;
  let expected = 0;
  for (const l of labels) {
    const pa = pairs.filter(([a]) => a === l).length / n;
    const pb = pairs.filter(([, b]) => b === l).length / n;
    expected += pa * pb;
  }
  return expected === 1 ? 1 : (observed - expected) / (1 - expected);
}

module.exports = { wilson, pairedDiff, cohenKappa };
