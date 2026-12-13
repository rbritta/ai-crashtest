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
  assert.doesNotMatch(text, /\u001b\[/, 'no color unless asked');
  assert.match(runText(a, { color: true }), /\u001b\[/);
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
