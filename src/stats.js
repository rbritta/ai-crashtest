'use strict';
// Intervals, so a number comes with how much it can be trusted. The unit of a suite is the case: repeating
// a case shows how the agent varies on it, but does not add cases, so intervals count cases, not attempts.

// ── distributions ─────────────────────────────────────────────────────────────
const LANCZOS = [0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61502916214059, 12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7];

/** log Γ(x), Lanczos approximation (15 significant digits). */
function lgamma(x) {
  if (x < 0.5) return Math.log(Math.PI / Math.abs(Math.sin(Math.PI * x))) - lgamma(1 - x);
  const y = x - 1;
  let a = LANCZOS[0];
  for (let i = 1; i < LANCZOS.length; i++) a += LANCZOS[i] / (y + i);
  const t = y + 7.5;
  return 0.5 * Math.log(2 * Math.PI) + (y + 0.5) * Math.log(t) - t + Math.log(a);
}

/** Continued fraction for the incomplete beta function (Numerical Recipes, betacf). */
function betacf(a, b, x) {
  const TINY = 1e-300;
  const clampTiny = (v) => (Math.abs(v) < TINY ? TINY : v);
  let c = 1;
  let d = 1 / clampTiny(1 - ((a + b) * x) / (a + 1));
  let h = d;
  for (let m = 1; m <= 300; m++) {
    const m2 = 2 * m;
    let aa = (m * (b - m) * x) / ((a - 1 + m2) * (a + m2));
    d = 1 / clampTiny(1 + aa * d);
    c = clampTiny(1 + aa / c);
    h *= d * c;
    aa = (-(a + m) * (a + b + m) * x) / ((a + m2) * (a + 1 + m2));
    d = 1 / clampTiny(1 + aa * d);
    c = clampTiny(1 + aa / c);
    const step = d * c;
    h *= step;
    if (Math.abs(step - 1) < 1e-15) break;
  }
  return h;
}

/** The regularized incomplete beta function I_x(a, b). */
function betaInc(a, b, x) {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const front = Math.exp(lgamma(a + b) - lgamma(a) - lgamma(b) + a * Math.log(x) + b * Math.log(1 - x));
  return x < (a + 1) / (a + b + 2) ? (front * betacf(a, b, x)) / a : 1 - (front * betacf(b, a, 1 - x)) / b;
}

/** P(T <= t) for Student's t with `df` degrees of freedom. */
function tCdf(t, df) {
  const tail = 0.5 * betaInc(df / 2, 0.5, df / (df + t * t));
  return t >= 0 ? 1 - tail : tail;
}

/** The p-quantile of Student's t with `df` degrees of freedom (by bisection; t(0.975, 23) = 2.0687). */
function tQuantile(p, df) {
  if (!(p > 0 && p < 1) || !(df > 0)) throw new RangeError('tQuantile needs 0 < p < 1 and df > 0');
  if (p < 0.5) return -tQuantile(1 - p, df);
  let lo = 0;
  let hi = 1e4;
  for (let i = 0; i < 200 && hi - lo > 1e-12; i++) {
    const mid = (lo + hi) / 2;
    if (tCdf(mid, df) < p) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

const lchoose = (n, k) => lgamma(n + 1) - lgamma(k + 1) - lgamma(n - k + 1);

/**
 * Fisher's exact test, one-sided: the chance of a gap at least this large between a baseline that passed
 * `a` of `n1` attempts and a candidate that passed `b` of `n2`, if both had the same pass rate. Small
 * means the candidate really passes less.
 */
function fisherLess(a, n1, b, n2) {
  const total = n1 + n2;
  const passes = a + b;
  let p = 0;
  for (let x = a; x <= Math.min(n1, passes); x++) p += Math.exp(lchoose(passes, x) + lchoose(total - passes, n1 - x) - lchoose(total, n1));
  return Math.min(1, p);
}

/**
 * The smallest p-value `fisherLess` can reach for these margins (`passes` passes in all, `n1` and `n2`
 * attempts): the one for a baseline that passed as much as it could. A case that passed every attempt in
 * both runs has 1 here: no outcome could have shown it got worse.
 */
function fisherLessFloor(passes, n1, n2) {
  const a = Math.min(n1, passes);
  return fisherLess(a, n1, passes - a, n2);
}

/**
 * Tarone's correction for many discrete tests at once (Biometrics 46, 1990): a test that could not reach
 * significance whatever the outcome does not count toward the correction. Given each test's smallest
 * reachable p-value, returns the smallest `tests` (k) such that at most k tests can reach alpha / k, and
 * `threshold` = alpha / k, the p-value each test must reach. Together the tests then flag something that
 * is noise with a chance of at most alpha, in place of alpha per test.
 */
function taroneThreshold(floors, alpha = 0.05) {
  const eps = 1e-12;
  for (let k = 1; k <= floors.length; k++) {
    if (floors.filter((p) => p <= alpha / k + eps).length <= k) return { tests: k, threshold: alpha / k };
  }
  return { tests: 0, threshold: alpha };
}

/**
 * One test for all the cases at once: does the candidate pass less often than the baseline, beyond chance?
 * Three attempts a side cannot show that one case broke once the cases are tested together, but three
 * cases that all went from passing to failing leave no doubt, and this is the test that sees it.
 * `cases` holds `{ a, n1, b, n2 }` per case: the baseline passed `a` of `n1` attempts, the candidate `b` of
 * `n2`. The statistic adds up how unlikely each drop is alone (minus the log of its one-sided Fisher
 * p-value, in steps of 0.01) over the cases whose drop is unlikely enough: p of 0.05 or less, or the least
 * the case could reach when that is more (one attempt a side reaches 0.5 at best). Small drops of flaky
 * cases add nothing, so they cannot bury one large drop, and a case that got better adds nothing either
 * (the truncated product method, Zaykin et al. 2002). If nothing changed, each case's attempts could
 * have fallen on either side, so its share follows the hypergeometric of its passes; adding up those of
 * every case gives the exact chance of a total this large. Returns `{ p, cases }`, `cases` counting those
 * that could have moved at all.
 */
function dropTest(cases) {
  const movable = cases.filter(({ a, n1, b, n2 }) => n1 > 0 && n2 > 0 && a + b > 0 && a + b < n1 + n2);
  if (!movable.length) return { p: 1, cases: 0 };
  const STEP = 0.01;
  // a drop's share: its surprise when the case passed less, nothing when it did not
  const share = (x, n1, n2, m) => {
    if (!(n2 * x > n1 * (m - x))) return 0;
    const p = fisherLess(x, n1, m - x, n2);
    const tau = Math.max(0.05, fisherLessFloor(m, n1, n2));
    return p <= tau + 1e-12 ? Math.floor(-Math.log(p) / STEP + 1e-9) : 0;
  };
  const observed = movable.reduce((t, { a, n1, b, n2 }) => t + share(a, n1, n2, a + b), 0);
  if (observed === 0) return { p: 1, cases: movable.length };
  // the distribution of the total, cut at the observed value: the last slot holds everything at or above it
  let dist = new Array(observed + 1).fill(0);
  dist[0] = 1;
  for (const { a, n1, b, n2 } of movable) {
    const m = a + b;
    const pmf = [];
    for (let x = Math.max(0, m - n2); x <= Math.min(n1, m); x++) {
      pmf.push([share(x, n1, n2, m), Math.exp(lchoose(n1, x) + lchoose(n2, m - x) - lchoose(n1 + n2, m))]);
    }
    const next = new Array(observed + 1).fill(0);
    for (let i = 0; i <= observed; i++) if (dist[i]) for (const [v, p] of pmf) next[Math.min(observed, i + v)] += dist[i] * p;
    dist = next;
  }
  return { p: Math.min(1, dist[observed]), cases: movable.length };
}

/**
 * How many attempts on each side a case needs before passing all of them and then failing all of them
 * (or the reverse) can reach `threshold`: the smallest n with 1 / C(2n, n) <= threshold.
 */
function attemptsToShow(threshold) {
  for (let n = 1; n <= 60; n++) if (Math.exp(-lchoose(2 * n, n)) <= threshold + 1e-12) return n;
  return null;
}

// ── intervals ─────────────────────────────────────────────────────────────────

/** Wilson score interval for a proportion, from the rate and the sample size (95% with z = 1.96). */
function wilsonRate(p, n, z = 1.96) {
  if (!n) return { low: null, high: null };
  const z2 = z * z;
  const center = (p + z2 / (2 * n)) / (1 + z2 / n);
  const half = (z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / (1 + z2 / n);
  return { low: Math.max(0, center - half), high: Math.min(1, center + half) };
}

/** Wilson score interval for `successes` of `n` independent trials (95% by default). */
function wilson(successes, n, z = 1.96) {
  return n ? wilsonRate(successes / n, n, z) : { low: null, high: null };
}

/**
 * A 95% interval for a rate measured over cases that were each tried several times: `groups` holds, per
 * case, `{ hits, n }`. Repeats of one case are not independent, so the sample counts as fewer attempts:
 * the attempts divided by the design effect of the clustering (estimated from how much the cases differ,
 * between 1 and the attempts per case), with Student's t on cases - 1 degrees of freedom. When every
 * attempt agrees there is nothing to estimate the clustering from, and each case counts once. With one
 * attempt per case this is the Wilson interval with t in place of z.
 */
function clusteredRate(groups) {
  const gs = groups.filter((g) => g.n > 0);
  const cases = gs.length;
  const n = gs.reduce((s, g) => s + g.n, 0);
  if (!n) return { rate: null, low: null, high: null, cases: 0, effectiveN: 0 };
  const hits = gs.reduce((s, g) => s + g.hits, 0);
  const p = hits / n;
  if (cases < 2) return { rate: p, ...wilsonRate(p, n), cases, effectiveN: n };
  let effectiveN;
  const independent = (p * (1 - p)) / n;
  if (independent === 0) effectiveN = cases;
  else {
    const clustered = ((cases / (cases - 1)) * gs.reduce((s, g) => s + (g.hits - p * g.n) ** 2, 0)) / (n * n);
    effectiveN = Math.min(n, Math.max(cases, (n * independent) / clustered || n));
  }
  return { rate: p, ...wilsonRate(p, effectiveN, tQuantile(0.975, cases - 1)), cases, effectiveN };
}

/**
 * Mean of paired differences (one per case) with a 95% interval on Student's t. For two runs of the same
 * cases, this is the change in pass rate and whether it is larger than the run-to-run noise. `detectable`
 * is the smallest change these cases would show beyond noise 80% of the time at this spread, which holds
 * how unevenly a real change fell over the cases; detectableFromNoise gives the noise alone.
 */
function pairedDiff(diffs) {
  const n = diffs.length;
  if (!n) return { mean: null, low: null, high: null, detectable: null, n: 0 };
  const mean = diffs.reduce((a, b) => a + b, 0) / n;
  if (n < 2) return { mean, low: null, high: null, detectable: null, n };
  const variance = diffs.reduce((a, d) => a + (d - mean) ** 2, 0) / (n - 1);
  const se = Math.sqrt(variance / n);
  const t = tQuantile(0.975, n - 1);
  return { mean, low: mean - t * se, high: mean + t * se, detectable: (t + tQuantile(0.8, n - 1)) * se, n };
}

/**
 * The smallest change in pass rate, spread evenly over the cases, that a comparison of these cases shows
 * beyond noise 80% of the time, from the noise alone: how much the attempts of each case vary within each
 * run (pooled over the cases, with n - 1 for each), not how much the two runs differ, so a large real
 * change does not make the suite look less precise. Each case is `{ a, n1, b, n2 }`: passes and scored
 * attempts in the two runs. null with fewer than 2 cases or no case run twice in a run.
 */
function detectableFromNoise(cases) {
  const cs = cases.filter((c) => c.n1 > 0 && c.n2 > 0);
  const k = cs.length;
  if (k < 2) return null;
  let ss = 0;
  let df = 0;
  for (const c of cs) {
    ss += c.a * (1 - c.a / c.n1) + c.b * (1 - c.b / c.n2);
    df += c.n1 - 1 + c.n2 - 1;
  }
  if (!df) return null;
  const perAttempt = ss / df;
  const noise = Math.sqrt(cs.reduce((s, c) => s + perAttempt * (1 / c.n1 + 1 / c.n2), 0) / k);
  return ((tQuantile(0.975, k - 1) + tQuantile(0.8, k - 1)) * noise) / Math.sqrt(k);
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
  // both raters used one and the same label: agreement is total but kappa is undefined
  return expected === 1 ? null : (observed - expected) / (1 - expected);
}

module.exports = { wilson, wilsonRate, clusteredRate, pairedDiff, detectableFromNoise, cohenKappa, tQuantile, tCdf, fisherLess, fisherLessFloor, taroneThreshold, attemptsToShow, dropTest, lgamma };
