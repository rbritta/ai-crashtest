'use strict';
// Test helpers. The tests never reach the network: fetch is replaced by one that throws, so a test
// that would call a model fails loudly instead of spending money.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

globalThis.fetch = async (url) => {
  throw new Error(`a test tried to reach the network: ${url}`);
};

function tmpDir(prefix = 'crashtest-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

/** A suite object as loadSuite would return it, with its files in a temp folder. */
function suiteIn(dir, def) {
  const { defineSuite } = require('../src/suite');
  const s = defineSuite({ ...def });
  return {
    ...s,
    file: path.join(dir, 'suite.js'),
    dir,
    cassette: path.join(dir, 'cassettes', `${s.name}.json`),
    lock: path.join(dir, `${s.name}.lock.json`),
    runs: path.join(dir, '.crashtest', 'runs'),
  };
}

/** A fake judge that answers from a function of the prompt, counting calls. */
function fakeJudge(decide) {
  const judge = {
    name: 'fake',
    model: 'fake-judge',
    fingerprint: { kind: 'fake' },
    calls: 0,
    async ask({ prompt }) {
      judge.calls++;
      const material = JSON.parse(prompt.slice(prompt.indexOf('{')));
      const v = decide(material, prompt);
      return { data: v, text: JSON.stringify(v), usage: { inputTokens: 10, outputTokens: 5 }, costUsd: 0.001, model: 'fake-judge' };
    },
  };
  return judge;
}

module.exports = { tmpDir, suiteIn, fakeJudge };
