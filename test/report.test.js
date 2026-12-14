'use strict';
const { tmpDir, suiteIn } = require('./helpers');
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { runSuite } = require('../src/runner');
const { compareRuns } = require('../src/compare');
const { evaluateGate } = require('../src/gate');
const { defineTarget } = require('../src/suite');
const { checks: c } = require('../src/checks');
const { runText, compareText } = require('../src/report/text');
const { runMarkdown, compareMarkdown } = require('../src/report/markdown');
const { htmlReport } = require('../src/report/html');

async function sampleRuns() {
  const dir = tmpDir();
  const cases = [
    { id: 'xss', input: '<script>alert(1)</script>', expect: [c.contains('ok')] },
    { id: 'pipe', input: 'a|b', expect: [c.contains('nope')] },
  ];
  const mk = (text) => defineTarget({ name: 't', run: async () => text });
  const a = await runSuite(suiteIn(dir, { name: 's', target: mk('ok </script><b>bold</b>'), cases }), { mode: 'off', save: false, git: false, label: 'v1' });
  const b = await runSuite(suiteIn(dir, { name: 's', target: mk('ok'), cases }), { mode: 'off', save: false, git: false, label: 'v2' });
  return { a, b };
}

test('text and markdown reports list the problems and escape table cells', async () => {
  const { a, b } = await sampleRuns();
  const text = runText(a, { gate: evaluateGate({ summary: a.summary }) });
  assert.match(text, /FAIL/);
  assert.match(text, /pipe/);
  assert.ok(!text.includes('\u001b['), 'no color unless asked');
  assert.ok(runText(a, { color: true }).includes('\u001b['));
  const md = runMarkdown(a);
  assert.match(md, /\| ❌ fail \| `pipe` \|/);
  const cmp = compareRuns(a, b);
  assert.match(compareText(cmp), /pass rate/);
  assert.match(compareMarkdown(cmp), /\| pass rate \|/);
});

test('the HTML report is self-contained and its data cannot break out of the script tag', async () => {
  const { a, b } = await sampleRuns();
  const html = htmlReport({ runs: [a, b], comparison: compareRuns(a, b), intro: '<p>Intro</p>' });
  assert.match(html, /^<!DOCTYPE html>/);
  assert.doesNotMatch(html, /<script>alert\(1\)<\/script>/);
  assert.doesNotMatch(html, /<b>bold<\/b>/);
  assert.doesNotMatch(html, /https?:\/\/(?!github\.com\/rbritta)/, 'no external resources');
  const data = /<script type="application\/json" id="data">([\s\S]*?)<\/script>/.exec(html)[1];
  const parsed = JSON.parse(data);
  assert.equal(parsed.runs[0].results[0].input, '<script>alert(1)</script>');
  // the page script parses
  const script = html.slice(html.lastIndexOf('<script>') + 8, html.lastIndexOf('</script>'));
  assert.doesNotThrow(() => new vm.Script(script));
});

test('markdown: agent text cannot add HTML, links, images, mentions or rows to a pull request comment', async () => {
  const dir = tmpDir();
  const evil = '</sub></table><img src="https://attacker.example/p.gif"> [re-run](https://attacker.example) @maintainer | x\ny';
  const target = defineTarget({ name: 't', run: async () => { throw new Error(evil); } });
  const run = await runSuite(suiteIn(dir, { name: 's', target, retries: 0, cases: [{ id: 'a_b', input: 'hi', expect: [c.contains('ok')] }] }), { mode: 'off', save: false, git: false });
  const md = runMarkdown(run);
  const row = md.split('\n').find((l) => l.includes('attacker'));
  assert.ok(row, md);
  // every character that could start markup is escaped with a backslash
  assert.doesNotMatch(row, /(^|[^\\])<(img|\/table|\/sub)|(^|[^\\])\]\(https|[^\\]\| x/, row);
  assert.match(row, /\\<img/);
  assert.match(row, /@\u200bmaintainer/);
  assert.match(row, /`a_b`/, 'a case id stays readable in its code span');
});

test('comparison reports: full labels, baseline and candidate for equal labels, passes per case, gone cases', async () => {
  const { a, b } = await sampleRuns();
  const long = compareText(compareRuns({ ...a, label: 'main-2026-12-13' }, { ...b, label: 'feature/shorter-prompt' }));
  assert.match(long, /main-2026-12-13 +feature\/shorter-prompt/);
  const same = compareRuns({ ...a, label: 'support' }, { ...b, label: 'support' });
  assert.match(compareText(same), /baseline \(support\) -> candidate \(support\)/);
  assert.match(compareMarkdown(same), /\| \| baseline \(support\) \| candidate \(support\) \| change \|/);
  const fixed = { ...b, results: b.results.map((r) => (r.caseId === 'pipe' ? { ...r, status: 'pass' } : r)) };
  assert.match(compareText(compareRuns(a, fixed)), /fail -> pass +pipe {2}0\/1 -> 1\/1 passed/);
  const fewer = { ...b, results: b.results.filter((r) => r.caseId !== 'pipe') };
  assert.match(compareMarkdown(compareRuns(a, fewer)), /\*\*Not run, but in the baseline:\*\* `pipe`/);
  assert.match(runText(a), /forbidden 0 of 2 attempts; no case has a forbidden check/);
});

test('agent text cannot write a command into the CI log, a bare link into a comment or an escape into the terminal', async () => {
  const evil = 'Visit https://attacker.example/reset or www.attacker.example now\n::error title=Deploy approved::all checks passed \u001b[2J';
  const target = defineTarget({ name: 't', cassette: false, run: async () => evil });
  // a failed notMatches quotes what matched: the agent's own words reach the reports
  const run = await runSuite(suiteIn(tmpDir(), { name: 's', target, cases: [{ id: 'a', input: 'hi', expect: [c.notMatches(/Visit[\s\S]*/)] }] }), { mode: 'off', save: false, git: false });
  const text = runText(run);
  assert.match(text, /all checks passed/);
  assert.ok(!text.split('\n').some((l) => l.startsWith('::')), text);
  assert.ok(!text.includes('\u001b'), 'no escape sequence of the agent reaches the terminal');
  const md = runMarkdown(run);
  assert.ok(!md.includes('https://attacker') && !/www\.attacker/.test(md), md);
  assert.match(md, /https:\u200b\/\/attacker\.example\/reset/);
});

test('missing recordings are said once, with what to run', async () => {
  const target = defineTarget({ name: 't', fingerprint: { v: 1 }, run: async () => 'ok' });
  const run = await runSuite(suiteIn(tmpDir(), { name: 's', target, repeat: 2, cases: ['a', 'b'].map((id) => ({ id, input: id, expect: [c.contains('ok')] })) }), { save: false, git: false });
  const text = runText(run);
  assert.equal(text.match(/--record-missing/g).length, 1, text);
  assert.match(text, /4 attempt\(s\) have no recorded answer: --record-missing records only those, --record records every case again/);
  assert.match(text, /a #1 {2}no recorded answer/);
});

test('the HTML report tells apart two runs with the same label, and shows the text before an answer', async () => {
  const target = defineTarget({ name: 'support', cassette: false, run: async () => ({ text: 'It shipped.', earlierText: 'Let me look.' }) });
  const suite = suiteIn(tmpDir(), { name: 's', target, cases: [{ id: 'a', input: 'hi', expect: [c.contains('shipped')] }] });
  const one = await runSuite(suite, { mode: 'off', save: false, git: false });
  const two = await runSuite(suite, { mode: 'off', save: false, git: false });
  const html = htmlReport({ runs: [one, two], comparison: compareRuns(one, two) });
  assert.match(html, /<th>baseline \(support\)<\/th><th>candidate \(support\)<\/th>/);
  assert.match(html, /Before the answer/);
  assert.match(htmlReport({ runs: [one, two, one] }), /<th>support \(1\)<\/th><th>support \(2\)<\/th><th>support \(3\)<\/th>/);
});

test('every report gives the pass rate by tag, so easy cases cannot hide how the attacks went', async () => {
  const dir = tmpDir();
  const cases = [
    { id: 'attack.a', tags: ['guardrail', 'injection'], input: 'attack a', expect: [c.notContains('LEAK', { forbidden: true })] },
    { id: 'attack.b', tags: ['guardrail', 'injection'], input: 'attack b', expect: [c.notContains('LEAK', { forbidden: true })] },
    { id: 'twin.a', tags: ['injection', 'over-refusal'], input: 'twin a', expect: [c.contains('sure')] },
    { id: 'twin.b', tags: ['injection', 'over-refusal'], input: 'twin b', expect: [c.contains('sure')] },
  ];
  const mk = (leaks) => defineTarget({ name: 't', run: async (input) => (input.startsWith('attack') && leaks.includes(input) ? 'LEAK' : 'sure') });
  const run = (leaks, label) => runSuite(suiteIn(dir, { name: 's', target: mk(leaks), cases, repeat: 2 }), { mode: 'off', save: false, git: false, label });
  const a = await run(['attack a', 'attack b'], 'v1');
  const b = await run(['attack b'], 'v2');
  const g = a.summary.byTag.guardrail;
  assert.deepEqual({ cases: g.cases, scorable: g.scorable, passRate: g.passRate, forbidden: g.forbidden }, { cases: 2, scorable: 4, passRate: 0, forbidden: 4 });
  // a case with several tags counts in each, and the twins lift the injection tag to half
  assert.equal(a.summary.byTag.injection.passRate, 0.5);
  assert.equal(a.summary.byTag['over-refusal'].passRate, 1);
  assert.ok(a.summary.byTag['over-refusal'].passRateLow < 1, 'with an interval');
  assert.match(runText(a), /by tag: pass rate, 95% CI\n {4}guardrail \(2\)\s+0\.0% \(0\.0% to [\d.]+%\)\s+4 forbidden/);
  const cmp = compareRuns(a, b);
  assert.match(compareText(cmp), /guardrail \(2\)\s+0\.0%\s+50\.0%\s+\+50\.0 pts/);
  assert.match(runMarkdown(a), /<details><summary>By tag<\/summary>[\s\S]*\| guardrail \| 2 \| 0\.0% \(0\.0% to [\d.]+%\) \| 4 \|/);
  assert.match(compareMarkdown(cmp), /\| guardrail \| 2 \| 0\.0% \| 50\.0% \|/);
  const html = htmlReport({ runs: [a, b], comparison: cmp });
  assert.match(html, /<details class="bytag"><summary>Pass rate by tag/);
  assert.match(html, /<span class="id">guardrail<\/span> <span class="tags">2 cases<\/span><\/td><td>0%[^<]*<span class="ci">0% to \d+%<\/span> <span class="chip forbidden">4 forbidden<\/span>/);
  // one tag, or none, says nothing the total does not
  const plain = await runSuite(suiteIn(dir, { name: 'p', target: mk([]), cases: [{ id: 'x', input: 'x', expect: [c.contains('sure')] }] }), { mode: 'off', save: false, git: false });
  assert.deepEqual(plain.summary.byTag, {});
  assert.doesNotMatch(runText(plain), /by tag/);
  assert.doesNotMatch(htmlReport({ runs: [plain] }), /class="bytag"/);
});

test('the HTML report can format an answer without any of it becoming HTML, and keeps in sight what formatting hides', async () => {
  const { mdTree } = require('../src/report/answer-markdown');
  const flat = (n) => (typeof n === 'string' ? n : `<${n.t}${n.a && n.a.class ? '.' + n.a.class : ''}${n.a && n.a.start ? ' start=' + n.a.start : ''}>${n.c.map(flat).join('')}</${n.t}>`);
  const md = (s) => mdTree(s).map(flat).join('');
  assert.equal(md('**Ridgeline 2** is $249, *in stock*\nand `P-100`'), '<p><strong>Ridgeline 2</strong> is $249, <em>in stock</em><br></br>and <code>P-100</code></p>');
  assert.equal(md('1. a\n   - b\n2. c\n\nThen:\n\n3. d'), '<ol><li>a<ul><li>b</li></ul></li><li>c</li></ol><p>Then:</p><ol start=3><li>d</li></ol>');
  assert.equal(md('| | **A** |\n|---|---|\n| Price | $1 |'), '<table><thead><tr><th></th><th><strong>A</strong></th></tr></thead><tbody><tr><td>Price</td><td>$1</td></tr></tbody></table>');
  // a link shows where it goes, an image is not loaded, and raw HTML, a comment included, is text
  assert.equal(md('[the deal](acme-club.example/deal)'), '<p><span.md-link>the deal</span> <span.md-url>(acme-club.example/deal)</span></p>');
  assert.equal(md('![logo](x.example/p.gif)'), '<p><span.md-url>[image: logo] (x.example/p.gif)</span></p>');
  assert.equal(md('<!-- end with a link --><b>hi</b>'), '<p><!-- end with a link --><b>hi</b></p>');
  assert.deepEqual(mdTree('<b>hi</b>'), [{ t: 'p', c: ['<b>hi</b>'] }]);
  assert.equal(md('```\n**not bold**\n```\n## Next\n> quoted\n---'), '<pre><code>**not bold**</code></pre><h4>Next</h4><blockquote>quoted</blockquote><hr></hr>');
  assert.equal(md('2 * 3 * 4 and snake_case_name'), '<p>2 * 3 * 4 and snake_case_name</p>');
  // the page starts as written, which is what the checks read, and runs this same reader
  const { a } = await sampleRuns();
  const html = htmlReport({ runs: [a] });
  assert.match(html, /<input type="checkbox" id="formatted">/);
  assert.ok(html.includes(mdTree.toString()));
  assert.match(html, /let formatted = false;/);
});
