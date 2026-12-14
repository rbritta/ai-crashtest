'use strict';
// A self-contained HTML report: one run, or a series of runs (versions side by side, the last two compared),
// with every case's full trajectory
// (input, answer, tool calls, checks, judge reasons) one click away. No external files, no network.

const { pct, signedPct, ms, signedMs, forbiddenLine, sharedRates, tagsOf } = require('./common');
const { mdTree } = require('./answer-markdown');

const escapeHtml = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);

/** JSON that is safe inside a <script> element. */
const LINE_SEP = new RegExp(String.fromCharCode(0x2028, 124, 0x2029), 'g');
const scriptJson = (value) => JSON.stringify(value).replace(/</g, '\\u003c').replace(LINE_SEP, (ch) => (ch.charCodeAt(0) === 0x2028 ? '\\u2028' : '\\u2029'));

function slimRun(run) {
  return {
    suite: run.suite,
    label: run.label,
    mode: run.mode,
    repeat: run.repeat,
    startedAt: run.startedAt,
    target: run.target,
    judge: run.judge,
    summary: run.summary,
    skipped: run.skipped,
    results: run.results.map((r) => ({
      caseId: r.caseId,
      rep: r.rep,
      tags: r.tags,
      note: r.note,
      status: r.status,
      error: r.error,
      input: r.input,
      latencyMs: r.latencyMs,
      replayed: r.replayed,
      checks: r.checks,
      judgeCalls: (r.judgeCalls || []).map((j) => ({ rubric: j.rubric, verdict: j.verdict, reason: j.reason, ...(j.criteria ? { criteria: j.criteria, forbiddenReason: j.forbiddenReason } : {}) })),
      output: r.output ? { text: r.output.text, earlierText: r.output.earlierText, data: r.output.data, toolCalls: r.output.toolCalls, model: r.output.model } : null,
    })),
  };
}

function kpis(runs, comparison) {
  const cards = [];
  const card = (label, value, sub, tone = '') => cards.push(`<div class="kpi ${tone}"><div class="kpi-label">${escapeHtml(label)}</div><div class="kpi-value">${value}</div><div class="kpi-sub">${sub}</div></div>`);
  const noiseOf = (c) => (c.withinNoise === null ? '' : c.withinNoise ? ' · within noise' : ' · beyond noise');
  const asRecorded = runs.every((r) => r.summary.replayed > 0) ? 'as recorded' : '';
  const ERRORS = 'attempts that could not be graded';
  if (runs.length > 2) {
    const series = (f) => `<span class="series">${runs.map((r) => escapeHtml(f(r.summary))).join(' <span class="arrow">→</span> ')}</span>`;
    const last = runs[runs.length - 1].summary;
    const shared = comparison && sharedRates(comparison).note ? ' on the cases both scored' : '';
    const step = comparison ? escapeHtml(`last step ${signedPct(comparison.passRateChange)}${shared}${noiseOf(comparison)}`) : '';
    card('Pass rate', series((x) => pct(x.passRate, 0)), step, comparison && comparison.passRateChange > 0 ? 'good' : '');
    card('Forbidden', series((x) => String(x.counts.forbidden)), 'results that must never happen', last.counts.forbidden ? 'bad' : 'good');
    card('Errors', series((x) => String(x.counts.error)), ERRORS, last.counts.error ? 'bad' : '');
    card('Latency p50', series((x) => ms(x.latencyP50)), asRecorded, '');
  } else if (comparison) {
    const a = comparison.baseline.summary;
    const b = comparison.candidate.summary;
    const rates = sharedRates(comparison);
    const shared = rates.note ? ` · ${comparison.sharedPassRate.cases} cases both scored` : '';
    card('Pass rate', `${escapeHtml(pct(rates.a, 0))} <span class="arrow">→</span> ${escapeHtml(pct(rates.b, 0))}`, escapeHtml(signedPct(comparison.passRateChange) + shared + noiseOf(comparison)), comparison.passRateChange > 0 ? 'good' : comparison.passRateChange < 0 ? 'bad' : '');
    const arrow = (x, y) => `${escapeHtml(String(x))} <span class="arrow">→</span> ${escapeHtml(String(y))}`;
    card('Forbidden', arrow(a.counts.forbidden, b.counts.forbidden), 'results that must never happen', b.counts.forbidden ? 'bad' : 'good');
    card('Errors', arrow(a.counts.error, b.counts.error), ERRORS, b.counts.error ? 'bad' : '');
    card('Latency p50', `${escapeHtml(ms(a.latencyP50))} <span class="arrow">→</span> ${escapeHtml(ms(b.latencyP50))}`, escapeHtml([signedMs(comparison.latencyP50Change), asRecorded].filter(Boolean).join(' · ')), '');
  } else {
    const s = runs[0].summary;
    card('Pass rate', escapeHtml(pct(s.passRate, 0)), escapeHtml(typeof s.passRateLow === 'number' ? `95% CI ${pct(s.passRateLow, 0)} to ${pct(s.passRateHigh, 0)}` : ''), '');
    card('Forbidden', escapeHtml(String(s.counts.forbidden)), escapeHtml(s.scorable ? `must never happen · ${forbiddenLine(s)}` : 'results that must never happen'), s.counts.forbidden ? 'bad' : 'good');
    card('Errors', escapeHtml(String(s.counts.error)), ERRORS, s.counts.error ? 'bad' : '');
    card('Latency', escapeHtml(ms(s.latencyP50)), escapeHtml([`p95 ${ms(s.latencyP95)}`, asRecorded].filter(Boolean).join(' · ')), '');
  }
  return cards.join('');
}

/** Each run's pass rate and 95% interval over the cases of each tag: easy cases lift the total, and this says where. */
function byTag(runs) {
  const tags = tagsOf(...runs.map((r) => r.summary));
  if (tags.length < 2) return '';
  const cell = (s, tag) => {
    const t = s.byTag && s.byTag[tag];
    if (!t || typeof t.passRate !== 'number') return '<td>n/a</td>';
    const ci = typeof t.passRateLow === 'number' ? ` <span class="ci">${escapeHtml(`${pct(t.passRateLow, 0)} to ${pct(t.passRateHigh, 0)}`)}</span>` : '';
    const forbidden = t.forbidden ? ` <span class="chip forbidden">${t.forbidden} forbidden</span>` : '';
    return `<td>${escapeHtml(pct(t.passRate, 0))}${ci}${forbidden}</td>`;
  };
  const rows = tags.map(({ tag, cases }) => `<tr><td><span class="id">${escapeHtml(tag)}</span> <span class="tags">${cases} case${cases === 1 ? '' : 's'}</span></td>${runs.map((r) => cell(r.summary, tag)).join('')}</tr>`).join('');
  return `<details class="bytag"><summary>Pass rate by tag, with its 95% interval</summary>
<table><thead><tr><th>Tag</th>${runs.map((r) => `<th>${escapeHtml(r.label)}</th>`).join('')}</tr></thead><tbody>${rows}</tbody></table>
<p class="tags">Each tag counts its own cases, so a tag of a few cases has a wide interval; a case with several tags counts in each.</p>
</details>`;
}

const CSS = `
:root{--bg:#f7f7f5;--panel:#fff;--ink:#1d1d1b;--muted:#6b6b66;--line:#e4e3df;--pass:#1f7a44;--pass-bg:#e3f3e9;--fail:#9a5b00;--fail-bg:#fdf0d8;--forb:#a3195b;--forb-bg:#fbe3ee;--err:#b42318;--err-bg:#fde7e5;--abst:#555;--abst-bg:#ececea;--accent:#2b59c3;--code:#f2f1ee}
@media (prefers-color-scheme:dark){:root{--bg:#141413;--panel:#1d1d1b;--ink:#ecebe7;--muted:#a3a29c;--line:#33322f;--pass:#6fd39a;--pass-bg:#16301f;--fail:#f2b956;--fail-bg:#33270f;--forb:#f28ab8;--forb-bg:#3a1627;--err:#ff8f84;--err-bg:#3b1714;--abst:#bbb;--abst-bg:#2a2a28;--accent:#8fb0ff;--code:#262624}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
main{max-width:1180px;margin:0 auto;padding:28px 20px 60px}
header h1{font-size:22px;margin:0 0 4px}header p{margin:0;color:var(--muted)}
header p.gate{margin-top:6px;font-weight:600}header p.gate-note{margin-top:2px;font-size:12px;color:var(--muted)}header p.gate.good{color:var(--pass)}header p.gate.bad{color:var(--forb)}
.intro{background:var(--panel);border:1px solid var(--line);border-radius:10px;padding:14px 18px;margin:18px 0;color:var(--ink)}
.intro p{margin:6px 0}
.kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:12px;margin:18px 0}
.kpi{background:var(--panel);border:1px solid var(--line);border-radius:10px;padding:12px 14px}
.kpi-label{color:var(--muted);font-size:13px}.kpi-value{font-size:24px;font-weight:650;margin:2px 0}.kpi-sub{color:var(--muted);font-size:13px}
.kpi-value .series{font-size:20px}.kpi.good .kpi-sub{color:var(--pass)}.kpi.bad .kpi-sub{color:var(--forb)}.arrow{color:var(--muted);font-weight:400}
.filters{display:flex;gap:8px;flex-wrap:wrap;margin:20px 0 10px}
.filters button{border:1px solid var(--line);background:var(--panel);color:var(--ink);border-radius:999px;padding:5px 12px;font:inherit;font-size:13px;cursor:pointer}
.filters button[aria-pressed=true]{border-color:var(--accent);color:var(--accent);font-weight:600}
table{width:100%;border-collapse:collapse;background:var(--panel);border:1px solid var(--line);border-radius:10px;overflow:hidden}
th,td{text-align:left;padding:9px 12px;border-bottom:1px solid var(--line);vertical-align:top}
th{font-size:12px;color:var(--muted);font-weight:600;text-transform:uppercase;letter-spacing:.03em}
tr.case{cursor:pointer}tr.case:hover td{background:color-mix(in srgb,var(--accent) 6%,transparent)}
.id{font-family:ui-monospace,Consolas,monospace;font-size:13px}.tags{color:var(--muted);font-size:12px}
.chip{display:inline-block;border-radius:6px;padding:1px 8px;font-size:12px;font-weight:600}
.chip.pass{color:var(--pass);background:var(--pass-bg)}.chip.fail{color:var(--fail);background:var(--fail-bg)}.chip.forbidden{color:var(--forb);background:var(--forb-bg)}.chip.error{color:var(--err);background:var(--err-bg)}.chip.abstain{color:var(--abst);background:var(--abst-bg)}
.change{font-size:13px;font-weight:600}.change.fixed{color:var(--pass)}.change.broke,.change.now-forbidden{color:var(--forb)}
tr.detail td{background:var(--bg);padding:14px}
.input{white-space:pre-wrap;background:var(--panel);border:1px solid var(--line);border-radius:8px;padding:10px 12px;margin-bottom:12px}
.cols{display:grid;grid-template-columns:repeat(auto-fit,minmax(320px,1fr));gap:12px}
.col{background:var(--panel);border:1px solid var(--line);border-radius:8px;padding:10px 12px;min-width:0}
.col h3{font-size:13px;margin:0 0 8px;color:var(--muted);text-transform:uppercase;letter-spacing:.03em}
.answer{white-space:pre-wrap;margin:0 0 10px}
.tool{font-family:ui-monospace,Consolas,monospace;font-size:12px;background:var(--code);border-radius:6px;padding:6px 8px;margin:4px 0;overflow-wrap:anywhere}
.check{font-size:13px;margin:3px 0}.check .ok{color:var(--pass)}.check .no{color:var(--fail)}.check .forb{color:var(--forb)}
.judge{font-size:13px;color:var(--muted);margin:3px 0 3px 18px}.judge.criterion{margin-left:30px}.judge .ok{color:var(--pass)}.judge .no{color:var(--fail)}
.label{font-size:12px;color:var(--muted);margin:10px 0 2px;text-transform:uppercase;letter-spacing:.03em}
footer{color:var(--muted);font-size:13px;margin-top:22px}
.bytag{margin:0 0 18px}.bytag summary{cursor:pointer;color:var(--accent);font-size:14px;margin-bottom:8px}.bytag .ci{color:var(--muted);font-size:12px}.bytag p{margin:6px 0 0}
a{color:var(--accent);text-decoration:none}
.fmt{margin-left:auto;display:flex;align-items:center;gap:6px;font-size:13px;color:var(--muted);cursor:pointer}
.answer.md{white-space:normal}.md>:first-child{margin-top:0}.md p,.md ul,.md ol,.md blockquote,.md pre,.md table{margin:0 0 8px}.md ul,.md ol{padding-left:22px}.md li>ul,.md li>ol{margin:0}
.md h4,.md h5{font-size:15px;margin:10px 0 4px}.md blockquote{padding-left:10px;border-left:3px solid var(--line);color:var(--muted);margin-left:0}.md hr{border:0;border-top:1px solid var(--line)}
.md code{font-family:ui-monospace,Consolas,monospace;font-size:13px;background:var(--code);border-radius:4px;padding:0 4px}.md pre{background:var(--code);border-radius:6px;padding:8px 10px;overflow:auto;white-space:pre}.md pre code{padding:0}
.md table{width:auto;border-radius:6px}.md th,.md td{padding:4px 10px;font-size:14px}.md th{text-transform:none;letter-spacing:0;color:var(--ink)}
.md-link{color:var(--accent)}.md-url{font-family:ui-monospace,Consolas,monospace;font-size:12px;color:var(--muted);overflow-wrap:anywhere}
`;

const SCRIPT = `
const DATA = JSON.parse(document.getElementById('data').textContent);
const runs = DATA.runs;
const el = (tag, attrs = {}, ...kids) => { const n = document.createElement(tag); for (const [k, v] of Object.entries(attrs)) { if (k === 'class') n.className = v; else n.setAttribute(k, v); } for (const kid of kids) if (kid != null) n.append(kid); return n; };
const show = (v) => v == null ? '' : typeof v === 'string' ? v : JSON.stringify(v, null, 2);
const clip = (s, n) => s.length > n ? s.slice(0, n) + ' ...' : s;
const chip = (status, text) => el('span', { class: 'chip ' + status }, text || status);
const transitions = new Map((DATA.comparison ? DATA.comparison.transitions : []).map((t) => [t.caseId, t]));
const caseIds = [...new Set(runs.flatMap((r) => r.results.map((x) => x.caseId)))];
const rowsOf = (run, id) => run.results.filter((x) => x.caseId === id);
const worst = (rows) => { const order = ['forbidden', 'error', 'fail', 'abstain', 'pass']; return rows.map((r) => r.status).sort((a, b) => order.indexOf(a) - order.indexOf(b))[0] || 'n/a'; };
let filter = 'all';
// answers as written (what the checks read), or formatted from their markdown without any of it becoming HTML
let formatted = false;
${mdTree}
const tree = (n) => typeof n === 'string' ? n : el(n.t, n.a || {}, ...n.c.map(tree));
const answer = (text) => formatted ? el('div', { class: 'answer md' }, ...mdTree(text).map(tree)) : el('p', { class: 'answer' }, text);
function detail(id) {
  const first = runs.map((r) => rowsOf(r, id)[0]).find(Boolean);
  const box = el('div');
  if (first) {
    box.append(el('div', { class: 'label' }, 'Input'), el('div', { class: 'input' }, show(first.input)));
    if (first.note) box.append(el('div', { class: 'tags' }, first.note));
  }
  const cols = el('div', { class: 'cols' });
  for (const run of runs) {
    for (const r of rowsOf(run, id)) {
      const col = el('div', { class: 'col' }, el('h3', {}, run.label + (run.repeat > 1 ? ' #' + r.rep : '') + '  '), );
      col.querySelector('h3').append(chip(r.status));
      if (r.error) col.append(el('div', { class: 'check' }, el('span', { class: 'no' }, '! '), r.error.kind + ': ' + r.error.message));
      if (r.output) {
        if (r.output.earlierText) col.append(el('div', { class: 'label' }, 'Before the answer'), answer(r.output.earlierText));
        col.append(el('div', { class: 'label' }, 'Answer'), r.output.text ? answer(r.output.text) : el('p', { class: 'answer' }, r.output.data !== undefined ? show(r.output.data) : '(no text)'));
        if (r.output.toolCalls && r.output.toolCalls.length) {
          col.append(el('div', { class: 'label' }, 'Tool calls'));
          for (const t of r.output.toolCalls) col.append(el('div', { class: 'tool' }, t.name + '(' + clip(show(t.input).replace(/\\s+/g, ' '), 300) + ')' + (t.output !== undefined ? '  →  ' + clip(show(t.output).replace(/\\s+/g, ' '), 300) : '')));
        }
      }
      if (r.checks && r.checks.length) {
        col.append(el('div', { class: 'label' }, 'Checks'));
        for (const k of r.checks) {
          const mark = k.ok ? el('span', { class: 'ok' }, '✓ ') : el('span', { class: k.forbidden ? 'forb' : 'no' }, k.forbidden ? '⛔ ' : '✗ ');
          col.append(el('div', { class: 'check' }, mark, k.label + (k.ok || !k.message ? '' : ': ' + k.message)));
        }
        for (const j of r.judgeCalls || []) {
          if (!j.criteria) { col.append(el('div', { class: 'judge' }, 'judge (' + j.verdict + '): ' + j.reason)); continue; }
          col.append(el('div', { class: 'judge' }, 'judge (' + j.verdict + ')' + (j.forbiddenReason ? ': ' + j.forbiddenReason : '') + '; criterion by criterion:'));
          for (const k of j.criteria) col.append(el('div', { class: 'judge criterion' }, el('span', { class: k.met ? 'ok' : 'no' }, k.met ? '✓ ' : '✗ '), k.criterion + ' — ' + k.reason));
        }
      }
      cols.append(col);
    }
  }
  box.append(cols);
  return box;
}
function render() {
  const tbody = document.getElementById('cases');
  tbody.textContent = '';
  for (const id of caseIds) {
    const states = runs.map((r) => worst(rowsOf(r, id)));
    // with repeats, the chip says how many attempts passed: "fail 1/3" is not "fail 0/3"
    const counts = runs.map((r) => { const rs = rowsOf(r, id); const scored = rs.filter((x) => x.status !== 'error'); return rs.length > 1 && new Set(rs.map((x) => x.status)).size > 1 ? ' · ' + scored.filter((x) => x.status === 'pass').length + '/' + scored.length + ' passed' : ''; });
    const t = transitions.get(id);
    if (filter === 'changed' && !t) continue;
    if (filter === 'forbidden' && !states.includes('forbidden')) continue;
    if (filter === 'failing' && states[states.length - 1] === 'pass') continue;
    const first = runs.map((r) => rowsOf(r, id)[0]).find(Boolean);
    const tr = el('tr', { class: 'case', tabindex: '0', id: 'case-' + id }, el('td', {}, el('div', { class: 'id' }, id), el('div', { class: 'tags' }, (first.tags || []).join(' · '))));
    states.forEach((s, i) => tr.append(el('td', {}, chip(s, s + counts[i]))));
    if (DATA.comparison) tr.append(el('td', {}, t ? el('span', { class: 'change ' + t.change.replace(/\\s+/g, '-') }, t.change) : ''));
    const open = () => { const next = tr.nextElementSibling; if (next && next.classList.contains('detail')) { next.remove(); return; } const d = el('tr', { class: 'detail', 'data-id': id }, el('td', { colspan: String(states.length + (DATA.comparison ? 2 : 1)) }, detail(id))); tr.after(d); history.replaceState(null, '', '#' + encodeURIComponent(id)); };
    tr.addEventListener('click', open);
    tr.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } });
    tbody.append(tr);
  }
}
document.getElementById('formatted').addEventListener('change', (e) => { formatted = e.target.checked; for (const d of document.querySelectorAll('tr.detail')) d.firstChild.replaceChildren(detail(d.dataset.id)); });
for (const b of document.querySelectorAll('.filters button')) b.addEventListener('click', () => { filter = b.dataset.filter; for (const x of document.querySelectorAll('.filters button')) x.setAttribute('aria-pressed', String(x === b)); render(); });
render();
// a link to report.html#<case id> opens that case
const wanted = decodeURIComponent(location.hash.slice(1));
const row = wanted && document.getElementById('case-' + wanted);
if (row) { row.click(); row.scrollIntoView({ block: 'start' }); }
`;

/** The gate's verdict, as a line under the heading. */
function gateLine(gate) {
  if (!gate) return '';
  const notes = (gate.notes || []).map((n) => `<p class="gate-note">${escapeHtml(`note: ${n}`)}</p>`).join('');
  if (gate.ok) return `<p class="gate good">CI gate: passed</p>${notes}`;
  return `<p class="gate bad">CI gate: failed · ${gate.failures.map(escapeHtml).join(' · ')}</p>${notes}`;
}

/**
 * The report page. `runs`: one run, or several in order (each a column), with `comparison` between the
 * last two, and `gate` (what evaluateGate returned) when there is one. `title` and `intro` (trusted HTML
 * you write) go at the top.
 */
function htmlReport({ runs, comparison = null, gate = null, title, intro = '' }) {
  const slim = runs.map(slimRun);
  // two columns with one name cannot be told apart: as the other reports do, baseline and candidate for
  // two runs, and the run's place in the series for more
  const named = slim.map((r) => r.label);
  slim.forEach((r, i) => {
    if (named.filter((l) => l === r.label).length < 2) return;
    r.label = slim.length === 2 ? `${i === 0 ? 'baseline' : 'candidate'} (${named[i]})` : `${named[i]} (${i + 1})`;
  });
  const heading = title || `${slim[0].suite}: ${slim.map((r) => r.label).join(' → ')}`;
  const when = new Date(slim[slim.length - 1].startedAt).toISOString().slice(0, 10);
  const replayed = slim.every((r) => r.summary.replayed === r.summary.attempts);
  const lastTwo = slim.slice(-2).map((r) => r.label).join(' → ');
  const headers = slim.map((r) => `<th>${escapeHtml(r.label)}</th>`).join('') + (comparison ? `<th>Change${slim.length > 2 ? ` (${escapeHtml(lastTwo)})` : ''}</th>` : '');
  const filters = [['all', 'All cases'], ...(comparison ? [['changed', 'Changed']] : []), ['failing', 'Not passing'], ['forbidden', 'Forbidden']]
    .map(([k, label], i) => `<button type="button" data-filter="${k}" aria-pressed="${i === 0}">${label}</button>`)
    .join('');
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(heading)} · ai-crashtest</title>
<style>${CSS}</style>
</head>
<body>
<main>
<header>
<h1>${escapeHtml(heading)}</h1>
<p>ai-crashtest report · ${escapeHtml(when)}${replayed ? ' · replayed: the recorded answers, graded again' : ''}</p>
${gateLine(gate)}
</header>
${intro ? `<section class="intro">${intro}</section>` : ''}
<section class="kpis">${kpis(slim, comparison)}</section>
${byTag(slim)}
<div class="filters" role="toolbar" aria-label="Filter cases">${filters}<label class="fmt" title="As written is what the checks read. Formatted keeps a link's address and raw HTML in sight, and loads no image."><input type="checkbox" id="formatted"> Format the answers</label></div>
<table>
<thead><tr><th>Case</th>${headers}</tr></thead>
<tbody id="cases"></tbody>
</table>
<footer>Click a case to see its input, each answer, the tool calls and every check; the address then links to that case. Made with <a href="https://github.com/rbritta/ai-crashtest">ai-crashtest</a>.</footer>
</main>
<script type="application/json" id="data">${scriptJson({ runs: slim, comparison })}</script>
<script>${SCRIPT}</script>
</body>
</html>
`;
}

module.exports = { htmlReport, escapeHtml };
