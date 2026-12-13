'use strict';
// A fingerprint ties a recording to one version of the agent. Two different versions must never get the
// same one, and the same version must get the same one on every machine and checkout.
const { tmpDir } = require('./helpers');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { defineTarget, targetId, normalizeCase } = require('../src/suite');
const { checks: c } = require('../src/checks');
const { caseFingerprint, gradingFingerprint } = require('../src/lock');
const { judges } = require('../src/judge');
const { hash, fingerprintFiles, ConfigError } = require('../src/util');

const idOf = (fingerprint) => targetId(defineTarget({ name: 't', fingerprint, run: async () => 'x' }));

test('a fingerprint reads the content of RegExps, Sets, Maps and bytes, not an empty {}', () => {
  assert.notEqual(idOf({ allow: /refund/ }), idOf({ allow: /delete/ }));
  assert.notEqual(idOf({ allow: /refund/i }), idOf({ allow: /refund/ }));
  assert.notEqual(idOf({ tools: new Set(['search']) }), idOf({ tools: new Set(['search', 'create_order']) }));
  assert.notEqual(idOf({ prices: new Map([['tent', 249]]) }), idOf({ prices: new Map([['tent', 199]]) }));
  assert.notEqual(idOf({ blob: Buffer.from('a') }), idOf({ blob: Buffer.from('b') }));
  // the order a Set or a Map was filled in does not matter
  assert.equal(idOf({ tools: new Set(['a', 'b']) }), idOf({ tools: new Set(['b', 'a']) }));
  assert.equal(idOf({ m: new Map([['a', 1], ['b', 2]]) }), idOf({ m: new Map([['b', 2], ['a', 1]]) }));
  // plain data hashes as it always did: recordings made before this change still replay
  assert.equal(hash({ b: 1, a: [1, 'x', null] }), hash(JSON.parse('{"a":[1,"x",null],"b":1}')));
});

test('a fingerprint that holds a class instance or contains itself is refused, with where it is', () => {
  class Client {
    // eslint-disable-next-line no-unused-private-class-members -- a private field is what a hash cannot see
    #key = 'secret';
    constructor(model) {
      this.model = model;
    }
  }
  assert.throws(() => idOf({ model: 'm', client: new Client('m') }), (err) => err instanceof ConfigError && /fingerprint\.client is a Client object/.test(err.message));
  const loop = { a: 1 };
  loop.self = loop;
  assert.throws(() => idOf(loop), /fingerprint\.self contains itself/);
  // the same object twice is not a loop
  const shared = { model: 'm' };
  assert.doesNotThrow(() => idOf({ a: shared, b: shared }));
});

test('CRLF line endings do not change a fingerprint: the same code hashes the same on Windows and Linux', () => {
  /* eslint-disable no-eval */
  const lf = eval('(function grade(out) {\n  return out.text.length > 3;\n})');
  const crlf = eval('(function grade(out) {\r\n  return out.text.length > 3;\r\n})');
  /* eslint-enable no-eval */
  assert.notEqual(lf.toString(), crlf.toString());
  // the target's run, when it is the fingerprint
  const run = (fn) => targetId(defineTarget({ name: 't', run: fn, cassette: false }));
  assert.equal(run(lf), run(crlf));
  // a function inside a fingerprint
  assert.equal(idOf({ grade: lf }), idOf({ grade: crlf }));
  // a custom check, in the lock
  const fp = (fn) => caseFingerprint(normalizeCase({ id: 'a', input: 'x', expect: [c.check('long', fn)] }, 0));
  assert.equal(fp(lf), fp(crlf));
  // the abstain rule, in the lock
  assert.deepEqual(gradingFingerprint({ abstain: lf }), gradingFingerprint({ abstain: crlf }));
  // a custom judge without a fingerprint of its own
  assert.equal(hash(judges.custom(lf).fingerprint), hash(judges.custom(crlf).fingerprint));
});

test('fingerprintFiles: the content of the agent source files, the same on every machine and checkout', () => {
  const root = tmpDir();
  const write = (rel, text) => {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  };
  write('agent/agent.js', 'const DAYS = 30;\nmodule.exports = DAYS;\n');
  write('agent/tools/refund.js', 'exports.window = "30 days";\n');
  write('agent/node_modules/dep/index.js', 'noise');
  write('agent/.cache/x.json', '{}');
  const files = [path.join(root, 'agent', 'agent.js'), path.join(root, 'agent', 'tools')];
  const first = fingerprintFiles(files);
  assert.match(first, /^[0-9a-f]{16}$/);
  // a dependency or a dot folder changing does not count
  write('agent/node_modules/dep/index.js', 'other noise');
  write('agent/.cache/x.json', '{"a":1}');
  assert.equal(fingerprintFiles(files), first);
  // a CRLF checkout of the same files counts the same
  write('agent/agent.js', 'const DAYS = 30;\r\nmodule.exports = DAYS;\r\n');
  assert.equal(fingerprintFiles(files), first);
  // the same files somewhere else (another machine, another clone) count the same
  const other = tmpDir();
  fs.cpSync(path.join(root, 'agent'), path.join(other, 'agent'), { recursive: true });
  assert.equal(fingerprintFiles([path.join(other, 'agent', 'agent.js'), path.join(other, 'agent', 'tools')]), first);
  // editing a helper the agent imports does change it
  write('agent/tools/refund.js', 'exports.window = "90 days";\n');
  assert.notEqual(fingerprintFiles(files), first);
  // so does renaming a file
  fs.renameSync(path.join(root, 'agent', 'tools', 'refund.js'), path.join(root, 'agent', 'tools', 'refunds.js'));
  assert.notEqual(fingerprintFiles(files), first);
  assert.throws(() => fingerprintFiles([path.join(root, 'nope.js')]), (err) => err instanceof ConfigError && /does not exist/.test(err.message));
  fs.mkdirSync(path.join(root, 'empty'));
  assert.throws(() => fingerprintFiles([path.join(root, 'empty')]), /no files under/);
});
