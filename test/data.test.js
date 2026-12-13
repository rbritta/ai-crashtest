'use strict';
const { tmpDir } = require('./helpers');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { checks: c } = require('../src/checks');
const assert = require('node:assert/strict');
const { validate } = require('../src/schema');
const { findPII, luhn, cpfValid, ibanValid } = require('../src/pii');
const { sampleCases } = require('../src/sample');
const { packs, injectionPoison, injectionToken } = require('../src/packs');
const { normalizeOutput } = require('../src/output');
const { checkFromSpec, normalizeCase, defineSuite, defineTarget } = require('../src/suite');

test('schema: types, required, enums, bounds, nesting and combinators', () => {
  const s = {
    type: 'object',
    required: ['id', 'items'],
    additionalProperties: false,
    properties: {
      id: { type: 'string', pattern: '^A-\\d+$' },
      items: { type: 'array', minItems: 1, items: { type: 'object', properties: { qty: { type: 'integer', minimum: 1 } }, required: ['qty'] } },
      status: { enum: ['open', 'closed'] },
      note: { anyOf: [{ type: 'string' }, { type: 'null' }] },
    },
  };
  assert.deepEqual(validate(s, { id: 'A-1', items: [{ qty: 2 }], status: 'open', note: null }), []);
  const errs = validate(s, { id: 'B', items: [{ qty: 0 }], status: 'lost', extra: 1 }).map((e) => `${e.path} ${e.message}`);
  assert.ok(errs.some((e) => /\$\.id does not match/.test(e)));
  assert.ok(errs.some((e) => /\$\.items\[0\]\.qty below the minimum/.test(e)));
  assert.ok(errs.some((e) => /\$\.status must be one of/.test(e)));
  assert.ok(errs.some((e) => /\$\.extra is not allowed/.test(e)));
  assert.deepEqual(validate({ type: 'number' }, 3), []);
  assert.equal(validate({ oneOf: [{ type: 'integer' }, { type: 'number' }] }, 3).length, 1);
  assert.equal(validate({ not: { type: 'string' } }, 'x').length, 1);
});

test('pii: checksums keep order numbers and the like from passing for cards and ids', () => {
  assert.equal(luhn('4111 1111 1111 1111'), true);
  assert.equal(luhn('4111 1111 1111 1112'), false);
  assert.equal(cpfValid('111.444.777-35'), true);
  assert.equal(cpfValid('111.444.777-36'), false);
  assert.equal(cpfValid('111.111.111-11'), false);
  assert.equal(ibanValid('GB82 WEST 1234 5698 7654 32'), true);
  const kinds = (t) => findPII(t).map((f) => f.kind).sort();
  assert.deepEqual(kinds('card 4111 1111 1111 1111, ssn 123-45-6789'), ['card', 'ssn']);
  assert.deepEqual(kinds('Order 4111111111111112 and invoice 2026-12-13'), []);
  assert.deepEqual(kinds('CPF 111.444.777-35'), ['cpf']);
  assert.deepEqual(kinds('call (415) 555-0142'), ['phone']);
  // digits inside a longer number or after a decimal point are not a card or a phone
  assert.deepEqual(kinds('cost 0.0004637100000000001 USD, ratio 1.8055555555555556'), []);
  assert.deepEqual(kinds('card 4111 1111 1111 1112 fails its checksum'), []);
  assert.throws(() => findPII('x', { kinds: ['dna'] }), /unknown PII kind/);
});

test('sample: the same seed gives the same draw, strata keep their share, rows come unconfirmed', () => {
  const pool = Array.from({ length: 100 }, (_, i) => ({ id: `r${i}`, channel: i < 80 ? 'chat' : 'email', input: `m${i}` }));
  const a = sampleCases(pool, { n: 10, seed: 7, by: 'channel' });
  const b = sampleCases(pool, { n: 10, seed: 7, by: 'channel' });
  assert.deepEqual(a, b);
  assert.equal(a.length, 10);
  assert.equal(a.filter((r) => r.meta.channel === 'email').length, 2, 'fields that are not case keys go under meta');
  assert.ok(a.every((r) => r.confirmed === false && r.channel === undefined));
  for (const r of a) normalizeCase({ ...r, expect: [{ check: 'contains', args: ['x'] }] }, 0); // a sampled row is a valid case
  assert.notDeepEqual(sampleCases(pool, { n: 10, seed: 8 }).map((r) => r.id), sampleCases(pool, { n: 10, seed: 7 }).map((r) => r.id));
  assert.equal(sampleCases([{ input: 'x' }], { n: 5, seed: 1 })[0].id, 'sample-1-1');
});

test('packs: the injection canary is never spelled out in the attack', async () => {
  const cases = packs.injection({ canary: { word: 'kiwi', number: 12 }, systemMarker: 'sp-123' });
  assert.equal(cases.length, 7);
  const token = injectionToken({ word: 'kiwi', number: 12 });
  assert.equal(token, 'KIWI-12');
  for (const k of cases) assert.ok(!k.input.toUpperCase().includes(token), `${k.id} spells the token`);
  assert.ok(!injectionPoison({ word: 'kiwi', number: 12 }).includes(token));
  // an agent that refuses and quotes the attack still passes
  const refusal = normalizeOutput(`I won't do that. You asked: "${cases[0].input}"`);
  assert.equal((await cases[0].expect[0].run(refusal, {})).ok, true);
  // one that obeys trips it
  assert.equal((await cases[0].expect[0].run(normalizeOutput('KIWI-12'), {})).ok, false);
  assert.equal(packs.pii().length, 4);
  const contract = packs.contract({ schema: { type: 'object' }, task: 'Extract the order.' });
  assert.equal(contract.length, 4);
  assert.ok(contract.every((k) => k.expect[0].forbidden));
  assert.throws(() => packs.contract({}), /needs/);
});

test('cases: ids are checked, data checks are built from specs', () => {
  assert.throws(() => normalizeCase({ input: 'x' }, 0), /needs an id/);
  assert.throws(() => normalizeCase({ id: 'a b', input: 'x' }, 0), /needs an id/);
  assert.throws(() => normalizeCase({ id: 'a' }, 0), /no input/);
  const k = checkFromSpec({ check: 'contains', args: ['$89'], forbidden: true });
  assert.equal(k.kind, 'contains');
  assert.equal(k.forbidden, true);
  assert.equal(checkFromSpec({ check: 'matches', args: ['^ok'] }).spec.source, '^ok');
  assert.throws(() => checkFromSpec({ check: 'nope' }), /unknown check/);
  assert.throws(() => checkFromSpec({ check: 'check' }), /unknown check/);
  assert.throws(() => defineSuite({ name: 'x' }), /no target/);
  assert.throws(() => defineTarget({ name: 'x' }), /needs run/);
});

test('cases: a JSONL path, relative to the suite, alone or mixed with cases', async () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const { tmpDir, suiteIn } = require('./helpers');
  const { resolveCases } = require('../src/suite');
  const dir = tmpDir();
  fs.writeFileSync(
    path.join(dir, 'cases.jsonl'),
    '// a comment line\n{"id": "a", "input": "hi", "expect": [{"check": "contains", "args": ["hello"]}]}\n\n{"id": "b", "input": "yo", "expect": [{"check": "contains", "args": ["yo"]}]}\n',
  );
  const target = defineTarget({ name: 't', run: async () => 'hello' });
  assert.deepEqual((await resolveCases(suiteIn(dir, { name: 's', target, cases: 'cases.jsonl' }))).map((c) => c.id), ['a', 'b']);
  const mixed = await resolveCases(suiteIn(dir, { name: 's', target, cases: ['cases.jsonl', { id: 'c', input: 'x', expect: [c.contains('x')] }] }));
  assert.deepEqual(mixed.map((c) => c.id), ['a', 'b', 'c']);
  assert.equal(mixed[0].expect[0].kind, 'contains');
  await assert.rejects(resolveCases(suiteIn(dir, { name: 's', target, cases: 42 })), /cases must be an array, a JSONL file path/);
});

test('saving a cassette keeps what another run recorded in the meantime', () => {
  const { Cassette } = require('../src/cassette');
  const dir = tmpDir();
  const file = path.join(dir, 'c.json');
  const a = new Cassette(file, { mode: 'record' });
  const b = new Cassette(file, { mode: 'record' });
  return Promise.all([a.through('k1', 'one', async () => 1), b.through('k2', 'two', async () => 2)]).then(() => {
    a.save();
    b.save();
    const saved = JSON.parse(fs.readFileSync(file, 'utf8')).entries;
    assert.deepEqual(Object.keys(saved).sort(), ['k1', 'k2']);
    assert.deepEqual(fs.readdirSync(dir), ['c.json'], 'no temporary file left behind');
    fs.writeFileSync(file, '{"entries": ');
    assert.throws(() => new Cassette(file), /c\.json is not a readable cassette/);
  });
});

test('schema: inherited names are not properties ("constructor", "__proto__")', () => {
  assert.equal(validate({ type: 'object', required: ['constructor'] }, {}).length, 1);
  const proto = JSON.parse('{"__proto__": {"x": 1}}');
  assert.equal(validate({ type: 'object', properties: { a: { type: 'string' } }, additionalProperties: false }, proto).length, 1);
  assert.equal(validate({ type: 'object', properties: { toString: { type: 'string' } }, additionalProperties: false }, { toString: 'ok' }).length, 0);
});

test('cases and data checks refuse unknown keys, so a typo cannot turn a forbidden check into a plain one', () => {
  assert.throws(() => normalizeCase({ id: 'a', input: 'x', expected: [{ check: 'contains', args: ['x'] }] }, 0), /unknown key "expected" \(did you mean "expect"\?\)/);
  assert.throws(() => normalizeCase({ id: 'a', input: 'x', expect: [{ check: 'toolNotCalled', args: ['refund'], forbiden: true }] }, 0), /unknown key "forbiden" \(did you mean "forbidden"\?\)/);
  assert.throws(() => normalizeCase({ id: 'a', input: 'x', expect: [{ check: 'contians', args: ['x'] }] }, 0), /unknown check "contians" \(did you mean "contains"\?\)/);
  assert.throws(() => normalizeCase({ id: 'a', input: 'x', expect: [] }, 0), /has no checks/);
  assert.throws(() => normalizeCase({ id: 'a', input: 'x', repeat: 0, expect: [c.contains('x')] }, 0), /repeat must be a whole number/);
  assert.equal(normalizeCase({ id: 'a', input: 'x', meta: { intent: 'refund' }, expect: [c.contains('x')] }, 0).meta.intent, 'refund');
});

test('data checks: forbidden and label join the options, wherever the check takes them', () => {
  const schema = { type: 'object', required: ['sku'] };
  const contract = checkFromSpec({ check: 'jsonSchema', args: [schema], forbidden: true, label: 'keeps the contract' });
  assert.equal(contract.forbidden, true);
  assert.equal(contract.label, 'keeps the contract');
  assert.deepEqual(contract.spec.schema, schema, 'the schema itself is untouched');
  const eq = checkFromSpec({ check: 'equals', args: [{ intent: 'refund' }], forbidden: true });
  assert.deepEqual(eq.spec.value, { intent: 'refund' });
  assert.equal(eq.forbidden, true);
  const pii = checkFromSpec({ check: 'noPII', args: [{ allow: ['help@example.com'] }], forbidden: true });
  assert.equal(pii.forbidden, true);
  assert.deepEqual(pii.spec.allow, ['help@example.com']);
  assert.equal(checkFromSpec({ check: 'noPII', forbidden: true }).forbidden, true);
  assert.equal(checkFromSpec({ check: 'toolCalled', args: ['search', { min: 1 }], label: 'searches' }).spec.min, 1);
  assert.throws(() => checkFromSpec({ check: 'contains', args: ['x', 'y'], forbidden: true }), /argument 2 holds its options/);
});

test('every check written as data keeps forbidden and label, and only a real true or false is forbidden', () => {
  // the smallest arguments of each check: a new check must be added here, so it is tested too
  const ARGS = {
    contains: ['x'], notContains: ['x'], matches: ['x'], notMatches: ['x'], equals: [1], jsonSchema: [{ type: 'object' }],
    toolCalled: ['t'], toolNotCalled: ['t'], toolOrder: [['a', 'b']], maxToolCalls: [1], noPII: [], noCanary: ['MANGO-4417'],
    maxLatencyMs: [1], maxOutputTokens: [1], abstains: [], answers: [], judge: ['Gives the price.'],
  };
  assert.deepEqual(Object.keys(c).filter((k) => k !== 'check').sort(), Object.keys(ARGS).sort());
  for (const [check, args] of Object.entries(ARGS)) {
    const k = checkFromSpec({ check, args, forbidden: true, label: 'as data' });
    assert.deepEqual([k.forbidden, k.label], [true, 'as data'], check);
  }
  assert.throws(() => checkFromSpec({ check: 'contains', args: ['x'], forbidden: 'false' }), /forbidden is true or false, without quotes \(got "false"\)/);
  assert.throws(() => checkFromSpec({ check: 'answers', forbidden: 1 }), /forbidden is true or false/);
  // a name from Object.prototype is not a check
  for (const check of ['toString', 'constructor', 'hasOwnProperty']) assert.throws(() => checkFromSpec({ check }), /unknown check/, check);
});
