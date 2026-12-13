'use strict';
// index.d.ts declares what src/index.js exports, nothing more and nothing less. The shapes themselves
// are checked by `npm run test:types`, which compiles test/types/usage.ts against index.d.ts.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

test('types: index.d.ts declares every export of the library, and only those', () => {
  const dts = fs.readFileSync(path.join(__dirname, '..', 'index.d.ts'), 'utf8');
  const declared = new Set([...dts.matchAll(/^export (?:const|function|class) (\w+)/gm)].map((m) => m[1]));
  const exported = new Set(Object.keys(require('../src/index')));
  assert.deepEqual([...exported].filter((k) => !declared.has(k)), [], 'exported but not declared');
  assert.deepEqual([...declared].filter((k) => !exported.has(k)), [], 'declared but not exported');
});
