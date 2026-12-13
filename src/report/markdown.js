'use strict';
// Markdown reports, for a pull request comment or GitHub's job summary ($GITHUB_STEP_SUMMARY).

const { pct, signedPct, usd, signedUsd, ms, signedMs, int, interval, why, byStatus } = require('./common');

const esc = (s) => String(s ?? '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
const ICON = { pass: '✅', fail: '❌', forbidden: '⛔', abstain: '➖', error: '⚠️' };

function gateMd(gate) {
  if (!gate) return [];
  if (gate.ok) return ['**Gate: passed**', ''];
  return ['**Gate: failed**', '', ...gate.failures.map((f) => `- ${esc(f)}`), ''];
}

function runMarkdown(run, { gate, limit = 50 } = {}) {
  const s = run.summary;
  const out = [`### ai-crashtest: ${esc(run.suite)} · ${esc(run.label)}`, ''];
  out.push(...gateMd(gate));
  out.push('| pass | fail | forbidden | abstain | error | pass rate | cost | latency p50 / p95 |');
  out.push('|---:|---:|---:|---:|---:|---|---:|---|');
  out.push(
    `| ${s.counts.pass} | ${s.counts.fail} | ${s.counts.forbidden} | ${s.counts.abstain} | ${s.counts.error} | ${pct(s.passRate)} (${interval(s) || 'n/a'}) | ${usd(s.costUsd)} | ${ms(s.latencyP50)} / ${ms(s.latencyP95)} |`,
  );
  out.push('');
  const bad = run.results.filter((r) => r.status !== 'pass').sort(byStatus);
  if (bad.length) {
    out.push('| | case | why |', '|---|---|---|');
    for (const r of bad.slice(0, limit)) out.push(`| ${ICON[r.status]} ${r.status} | \`${esc(r.caseId)}\`${run.repeat > 1 ? ` #${r.rep}` : ''} | ${esc(why(r))} |`);
    if (bad.length > limit) out.push(`| | | and ${bad.length - limit} more |`);
    out.push('');
  }
  const notes = [];
  if (s.replayed) notes.push(`${s.replayed} of ${s.attempts} answers replayed from the cassette`);
  if (s.flaky.length) notes.push(`flaky: ${s.flaky.map((x) => `\`${x}\``).join(', ')}`);
  if (run.skipped.length) notes.push(`${run.skipped.length} case(s) skipped (not confirmed)`);
  notes.push(`tokens in ${int(s.usage.inputTokens)}, out ${int(s.usage.outputTokens)}${s.judgeCostUsd ? `; judge ${usd(s.judgeCostUsd)}` : ''}`);
  out.push(`<sub>${notes.join(' · ')}</sub>`, '');
  return out.join('\n');
}

function compareMarkdown(cmp, { gate } = {}) {
  const a = cmp.baseline.summary;
  const b = cmp.candidate.summary;
  const out = [`### ai-crashtest: ${esc(cmp.suite)} · ${esc(cmp.baseline.label)} → ${esc(cmp.candidate.label)}`, ''];
  out.push(...gateMd(gate));
  const noise = cmp.withinNoise === null ? '' : cmp.withinNoise ? ' (within noise)' : ' (beyond noise)';
  out.push(`| | ${esc(cmp.baseline.label)} | ${esc(cmp.candidate.label)} | change |`, '|---|---:|---:|---|');
  out.push(`| pass rate | ${pct(a.passRate)} | ${pct(b.passRate)} | ${signedPct(cmp.passRateChange)}${noise} |`);
  out.push(`| forbidden | ${a.counts.forbidden} | ${b.counts.forbidden} | ${cmp.forbiddenChange >= 0 ? '+' : ''}${cmp.forbiddenChange} |`);
  out.push(`| errors | ${a.counts.error} | ${b.counts.error} | ${cmp.errorChange >= 0 ? '+' : ''}${cmp.errorChange} |`);
  out.push(`| cost | ${usd(a.costUsd)} | ${usd(b.costUsd)} | ${signedUsd(cmp.costChange)} |`);
  out.push(`| latency p50 | ${ms(a.latencyP50)} | ${ms(b.latencyP50)} | ${signedMs(cmp.latencyP50Change)} |`);
  out.push(`| latency p95 | ${ms(a.latencyP95)} | ${ms(b.latencyP95)} | ${signedMs(cmp.latencyP95Change)} |`);
  out.push('');
  if (cmp.transitions.length) {
    out.push('| change | case |', '|---|---|');
    for (const t of cmp.transitions) out.push(`| ${esc(t.change)} | \`${esc(t.caseId)}\` |`);
    out.push('');
  }
  return out.join('\n');
}

module.exports = { runMarkdown, compareMarkdown };
