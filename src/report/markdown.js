'use strict';
// Markdown reports, for a pull request comment or GitHub's job summary ($GITHUB_STEP_SUMMARY).

const { oneLine } = require('../util');
const { pct, signedPct, ms, signedMs, interval, forbiddenLine, labels, detectable, sharedRates, evidenceNote, why, byStatus, tagsOf, tagRate } = require('./common');

// Agent text goes into a table cell of a pull request comment: no HTML, links, images, mentions or
// code spans of its own, and no line breaks that end the row. A bare URL would become a link on its own
// (GitHub links https://... and www. without brackets): a zero-width space keeps it text.
const esc = (s) =>
  oneLine(s)
    .replace(/[\\`*_[\]<>|!#~]/g, (ch) => `\\${ch}`)
    .replace(/&/g, '&amp;')
    .replace(/@/g, '@\u200b')
    .replace(/:\/\//g, ':\u200b//')
    .replace(/\b(www)\./gi, '$1\u200b.');
// a case id is letters, digits and . _ : - (checked when the suite loads): safe in a code span as is
const code = (id) => `\`${String(id).replace(/`/g, '')}\``;
const ICON = { pass: '✅', fail: '❌', forbidden: '⛔', abstain: '➖', error: '⚠️' };

function gateMd(gate) {
  if (!gate) return [];
  const notes = (gate.notes || []).map((n) => `<sub>note: ${esc(n)}</sub>`);
  if (gate.ok) return ['**Gate: passed**', '', ...(notes.length ? [...notes, ''] : [])];
  return ['**Gate: failed**', '', ...gate.failures.map((f) => `- ${esc(f)}`), '', ...(notes.length ? [...notes, ''] : [])];
}

function runMarkdown(run, { gate, limit = 50 } = {}) {
  const s = run.summary;
  const out = [`### ai-crashtest: ${esc(run.suite)} · ${esc(run.label)}`, ''];
  out.push(...gateMd(gate));
  out.push('| pass | fail | forbidden | abstain | error | pass rate | latency p50 / p95 |');
  out.push('|---:|---:|---:|---:|---:|---|---|');
  out.push(
    `| ${s.counts.pass} | ${s.counts.fail} | ${s.counts.forbidden} | ${s.counts.abstain} | ${s.counts.error} | ${pct(s.passRate)} (${interval(s) || 'n/a'}) | ${ms(s.latencyP50)} / ${ms(s.latencyP95)} |`,
  );
  out.push('');
  if (s.scorable) out.push(`Forbidden: ${forbiddenLine(s)}.`, '');
  const tags = tagsOf(s);
  if (tags.length > 1) {
    out.push('<details><summary>By tag</summary>', '', '| tag | cases | pass rate (95% CI) | forbidden |', '|---|---:|---|---:|');
    for (const { tag, cases } of tags) out.push(`| ${esc(tag)} | ${cases} | ${tagRate(s, tag)} | ${s.byTag[tag].forbidden} |`);
    out.push('', '</details>', '');
  }
  const bad = run.results.filter((r) => r.status !== 'pass').sort(byStatus);
  if (bad.length) {
    out.push('| | case | why |', '|---|---|---|');
    for (const r of bad.slice(0, limit)) out.push(`| ${ICON[r.status]} ${r.status} | ${code(r.caseId)}${run.repeat > 1 ? ` #${r.rep}` : ''} | ${esc(why(r))} |`);
    if (bad.length > limit) out.push(`| | | and ${bad.length - limit} more |`);
    out.push('');
  }
  const notes = [];
  if (s.replayed) notes.push(`${s.replayed} of ${s.attempts} answers replayed from the recording, latency as recorded`);
  if (s.flaky.length) notes.push(`flaky: ${s.flaky.map(code).join(', ')}`);
  if (s.rerecorded) notes.push(`${s.rerecorded} answer(s) from a recording made more than once`);
  if (run.skipped.length) notes.push(`${run.skipped.length} case(s) skipped (not confirmed)`);
  if (run.unread && run.unread.length) notes.push(`${run.unread.length} case(s) graded fewer attempts than were recorded`);
  if (notes.length) out.push(`<sub>${notes.join(' · ')}</sub>`, '');
  return out.join('\n');
}

function compareMarkdown(cmp, { gate } = {}) {
  const a = cmp.baseline.summary;
  const b = cmp.candidate.summary;
  const [la, lb] = labels(cmp);
  const out = [`### ai-crashtest: ${esc(cmp.suite)} · ${esc(la)} → ${esc(lb)}`, ''];
  out.push(...gateMd(gate));
  const noise = cmp.withinNoise === null ? '' : cmp.withinNoise ? ' (within noise)' : ' (beyond noise)';
  out.push(`| | ${esc(la)} | ${esc(lb)} | change |`, '|---|---:|---:|---|');
  const rates = sharedRates(cmp);
  out.push(`| pass rate | ${pct(rates.a)} | ${pct(rates.b)} | ${signedPct(cmp.passRateChange)}${noise} |`);
  out.push(`| forbidden | ${a.counts.forbidden} | ${b.counts.forbidden} | ${cmp.forbiddenChange >= 0 ? '+' : ''}${cmp.forbiddenChange} |`);
  out.push(`| errors | ${a.counts.error} | ${b.counts.error} | ${cmp.errorChange >= 0 ? '+' : ''}${cmp.errorChange} |`);
  out.push(`| latency p50 | ${ms(a.latencyP50)} | ${ms(b.latencyP50)} | ${signedMs(cmp.latencyP50Change)} |`);
  out.push(`| latency p95 | ${ms(a.latencyP95)} | ${ms(b.latencyP95)} | ${signedMs(cmp.latencyP95Change)} |`);
  out.push('');
  const notes = [rates.note, detectable(cmp)].filter(Boolean);
  if (notes.length) out.push(`<sub>${notes.map(esc).join(' · ')}</sub>`, '');
  const tags = tagsOf(a, b);
  if (tags.length > 1) {
    const rate = (s, tag) => (s.byTag && s.byTag[tag] ? pct(s.byTag[tag].passRate) : 'n/a');
    out.push('<details><summary>By tag, as measured (a tag of few cases moves a lot by chance)</summary>', '', `| tag | cases | ${esc(la)} | ${esc(lb)} |`, '|---|---:|---:|---:|');
    for (const { tag, cases } of tags) out.push(`| ${esc(tag)} | ${cases} | ${rate(a, tag)} | ${rate(b, tag)} |`);
    out.push('', '</details>', '');
  }
  if (cmp.transitions.length) {
    out.push('| change | case | passed |', '|---|---|---|');
    for (const t of cmp.transitions) out.push(`| ${esc(t.change)} | ${code(t.caseId)} | ${t.passes ? esc(`${t.passes[0]} → ${t.passes[1]}`) : ''} |`);
    out.push('');
    const evidence = evidenceNote(cmp);
    if (evidence) out.push(`<sub>${esc(evidence)}</sub>`, '');
  }
  // a case that is gone can hide one that broke, so it is said out loud
  if (cmp.onlyInBaseline.length) out.push(`**Not run, but in the baseline:** ${cmp.onlyInBaseline.map((id) => code(id)).join(', ')}`, '');
  if (cmp.onlyInCandidate.length) out.push(`New cases: ${cmp.onlyInCandidate.map((id) => code(id)).join(', ')}`, '');
  return out.join('\n');
}

module.exports = { runMarkdown, compareMarkdown };
