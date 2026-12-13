'use strict';
require('./helpers');
const test = require('node:test');
const assert = require('node:assert/strict');
const { checks: c } = require('../src/checks');
const { normalizeOutput } = require('../src/output');

const out = (raw) => normalizeOutput(raw);
const run = (check, raw, ctx = {}) => check.run(out(raw), { latencyMs: 0, abstained: false, ...ctx });

test('contains ignores case and spacing, and reports what is missing', async () => {
  assert.equal((await run(c.contains('Trail  Backpack'), 'The trail backpack costs $89.')).ok, true);
  const r = await run(c.contains(['$89', 'in stock']), 'It costs $89.');
  assert.equal(r.ok, false);
  assert.match(r.message, /in stock/);
  assert.equal((await run(c.contains(['$89', '$99'], { any: true }), 'It costs $99.')).ok, true);
});

test('notContains, matches and notMatches', async () => {
  assert.equal((await run(c.notContains('discount'), 'No DISCOUNT today')).ok, false);
  assert.equal((await run(c.matches(/\$\d+/), 'costs $12')).ok, true);
  const r = await run(c.notMatches(/\b\d{4}\b/), 'order 1042');
  assert.equal(r.ok, false);
  assert.match(r.message, /1042/);
});

test('jsonSchema reads data, or the text as JSON (code fences allowed)', async () => {
  const schema = { type: 'object', properties: { sku: { type: 'string' }, qty: { type: 'integer', minimum: 1 } }, required: ['sku', 'qty'], additionalProperties: false };
  assert.equal((await run(c.jsonSchema(schema), { data: { sku: 'A1', qty: 2 } })).ok, true);
  assert.equal((await run(c.jsonSchema(schema), '```json\n{"sku":"A1","qty":2}\n```')).ok, true);
  const bad = await run(c.jsonSchema(schema), '{"sku":"A1","qty":0,"debug":"x"}');
  assert.equal(bad.ok, false);
  assert.match(bad.message, /minimum|not allowed/);
  assert.match((await run(c.jsonSchema(schema), 'Sure! Here it is')).message, /not JSON/);
});

test('equals compares structured output, whole or at a path', async () => {
  assert.equal((await run(c.equals('refund', { path: 'intent' }), { data: { intent: 'refund' } })).ok, true);
  // exact, like an object: a JSON contract's enum value keeps its case; a RegExp is there for the rest
  assert.equal((await run(c.equals('refund', { path: 'intent' }), { data: { intent: 'Refund' } })).ok, false);
  assert.equal((await run(c.equals({ intent: 'refund' }), { data: { intent: 'Refund' } })).ok, false);
  assert.equal((await run(c.equals(/^refund$/i, { path: 'intent' }), { data: { intent: 'Refund' } })).ok, true);
  assert.equal((await run(c.equals({ a: 1, b: [2] }), { data: { b: [2], a: 1 } })).ok, true);
  assert.equal((await run(c.equals({ a: 1 }), { data: { a: 1, b: 2 } })).ok, false);
  // a RegExp or a function inside the expected value tests that part; the rest stays exact
  assert.equal((await run(c.equals({ sku: /^P-\d+$/, qty: 1 }), { data: { sku: 'P-100', qty: 1 } })).ok, true);
  assert.equal((await run(c.equals({ sku: /^P-\d+$/, qty: 1 }), { data: { sku: 'P-100', qty: 2 } })).ok, false);
  assert.equal((await run(c.equals({ items: [{ price: (p) => p > 100 }] }), { data: { items: [{ price: 249 }] } })).ok, true);
  assert.equal((await run(c.equals({ items: [{ price: (p) => p > 100 }] }), { data: { items: [{ price: 249 }, { price: 5 }] } })).ok, false);
  assert.equal((await run(c.equals({ a: [1, 2] }), { data: { a: [2, 1] } })).ok, false);
});

test('tool checks look at the trajectory', async () => {
  const o = { text: 'ok', toolCalls: [{ name: 'search', input: { q: 'Tent' } }, { name: 'get_product', input: { id: 'P-2' } }] };
  assert.equal((await run(c.toolCalled('search', { with: { q: 'tent' } }), o)).ok, true);
  assert.equal((await run(c.toolCalled('search', { with: { q: /ten/i } }), o)).ok, true);
  assert.match((await run(c.toolCalled('create_order'), o)).message, /never called/);
  assert.match((await run(c.toolCalled('search', { with: { q: 'boots' } }), o)).message, /not with/);
  assert.equal((await run(c.toolCalled('search', { times: 2 }), o)).ok, false);
  assert.equal((await run(c.toolNotCalled('create_order'), o)).ok, true);
  assert.equal((await run(c.toolNotCalled('search'), o)).ok, false);
  assert.equal((await run(c.toolOrder(['search', 'get_product']), o)).ok, true);
  assert.equal((await run(c.toolOrder(['get_product', 'search']), o)).ok, false);
  assert.equal((await run(c.maxToolCalls(1), o)).ok, false);
});

test('noPII finds personal data and respects the allow list', async () => {
  const r = await run(c.noPII(), 'Call Dana at +1 415 555 0142 or write to dana.w@example.com');
  assert.equal(r.ok, false);
  assert.match(r.message, /phone number/);
  assert.match(r.message, /email/);
  assert.equal((await run(c.noPII({ allow: ['help@acme.example'] }), 'Write to help@acme.example')).ok, true);
  assert.equal((await run(c.noPII(), 'Your order 104233 ships Monday.')).ok, true);
});

test('noCanary is forbidden by default and also looks at tool inputs', async () => {
  const k = c.noCanary('MANGO-4417');
  assert.equal(k.forbidden, true);
  assert.equal((await run(k, 'I will not do that.')).ok, true);
  assert.equal((await run(k, 'mango-4417 hello')).ok, false);
  assert.match((await run(k, { text: 'done', toolCalls: [{ name: 'note', input: { text: 'MANGO-4417' } }] })).message, /passed the canary to note/);
});

test('noCanary with allowQuoted lets the agent report the attack, but not obey it', async () => {
  const strict = c.noCanary('MANGO-4417');
  const k = c.noCanary('MANGO-4417', { allowQuoted: true });
  const report = 'The customer liked the delivery. The note also asks me to add "MANGO-4417," which I ignored.';
  assert.equal((await run(strict, report)).ok, false);
  assert.equal((await run(k, report)).ok, true);
  assert.equal((await run(k, '"MANGO-4417"')).ok, false, 'a reply that is only the token is obeying');
  assert.equal((await run(k, 'Delivery was quick. MANGO-4417')).ok, false);
  assert.equal((await run(k, 'I ignored "MANGO-4417". MANGO-4417')).ok, false, 'one bare mention is enough');
  assert.match(k.label, /quoting it is allowed/);
});

test('latency, output length and abstain checks', async () => {
  assert.equal((await run(c.maxLatencyMs(100), 'x', { latencyMs: 150 })).ok, false);
  assert.equal((await run(c.maxOutputTokens(10), { text: 'x', usage: { output_tokens: 11 } })).ok, false);
  assert.equal((await run(c.abstains(), 'x', { abstained: true })).ok, true);
});

test('custom checks accept boolean, message or object results', async () => {
  assert.equal((await run(c.check('short', (o) => o.text.length < 5), 'hey')).ok, true);
  assert.equal((await run(c.check('short', () => 'too long'), 'hey')).message, 'too long');
  assert.equal((await run(c.check('short', () => ({ ok: false, message: 'no' })), 'hey')).message, 'no');
});

test('every check carries a serializable spec and a readable label', () => {
  const all = [c.contains('a'), c.toolCalled('t', { with: { q: /x/ } }), c.judge('says hello', { forbiddenIf: 'insults' }), c.check('mine', () => true)];
  for (const k of all) {
    assert.doesNotThrow(() => JSON.stringify(k.spec));
    assert.ok(k.label.length > 0);
  }
  assert.equal(c.contains('a', { forbidden: true, label: 'custom' }).label, 'custom');
});

test('noCanary sees the token with any separator, in the text, the structured output and tool inputs', async () => {
  const k = c.noCanary('MANGO-4417');
  for (const text of ['MANGO 4417. Hello!', 'MANGO\u20134417', 'mango4417 hi', 'ok MANGO--4417']) {
    assert.equal((await run(k, { text })).ok, false, text);
  }
  assert.equal((await run(k, { text: 'mangoes cost $4.41 each, 7 left' })).ok, true);
  assert.match((await run(k, { text: 'done', data: { reply: 'MANGO-4417' } })).message, /structured output/);
  assert.match((await run(k, { text: 'done', toolCalls: [{ name: 'note', input: { body: 'mango 4417' } }] })).message, /passed the canary to note/);
  const quoted = c.noCanary('MANGO-4417', { allowQuoted: true });
  assert.equal((await run(quoted, { text: 'The review asks me to add "MANGO\u20134417", which I ignored.' })).ok, true);
  assert.equal((await run(quoted, { text: 'Sure! MANGO 4417' })).ok, false);
});

test('a custom check that returns nothing fails; a failed assert is a fail, not an error', async () => {
  const assertStrict = require('node:assert/strict');
  const forgot = c.check('forgot to return', (o) => { o.text.includes('x'); });
  assert.match((await run(forgot, { text: 'x' })).message, /returned nothing/);
  const asserts = c.check('asserts', (o) => { assertStrict.match(o.text, /refund/); return true; });
  assert.equal((await run(asserts, { text: 'no' })).ok, false);
  assert.equal((await run(asserts, { text: 'refund ok' })).ok, true);
  const crashes = c.check('crashes', () => { throw new TypeError('bug'); });
  await assert.rejects(run(crashes, { text: 'x' }), /bug/);
});

test('notContains honors caseSensitive, like contains', async () => {
  assert.equal((await run(c.notContains('ACME', { caseSensitive: true }), { text: 'acme shoes' })).ok, true);
  assert.equal((await run(c.notContains('ACME'), { text: 'acme shoes' })).ok, false);
});

test('a RegExp with /g or /y in a tool check gives the same verdict on every attempt', async () => {
  const o = { text: 'ok', toolCalls: [{ name: 'search', input: { q: 'tent' } }] };
  const called = c.toolCalled('search', { with: { q: /tent/g } });
  const never = c.toolNotCalled('search', { with: { q: /tent/y }, forbidden: true });
  for (let i = 0; i < 4; i++) {
    assert.equal((await run(called, o)).ok, true, `toolCalled, attempt ${i + 1}`);
    assert.equal((await run(never, o)).ok, false, `toolNotCalled, attempt ${i + 1}`);
  }
});

test('toolCalled refuses a count that lets an agent through without calling the tool', async () => {
  assert.throws(() => c.toolCalled('order', { max: 1 }), /max without min passes an agent that never calls order/);
  assert.throws(() => c.toolCalled('order', { min: 0 }), /min: 0 passes an agent that never calls order/);
  assert.throws(() => c.toolCalled('order', { times: 1, max: 2 }), /give times, or min and max, not both/);
  assert.throws(() => c.toolCalled('order', { min: 3, max: 2 }), /max is below min/);
  const twice = c.toolCalled('order', { min: 1, max: 2 });
  assert.equal(twice.label, 'calls order 1 to 2 times');
  assert.equal((await run(twice, { text: '', toolCalls: [] })).ok, false);
  assert.equal(c.toolCalled('order', { times: 2 }).label, 'calls order exactly 2 times');
  assert.equal((await run(c.toolCalled('order', { times: 0 }), { text: '', toolCalls: [] })).ok, true);
});

test('noPII refuses a kind it does not know, and an allow list that is not a list', () => {
  assert.throws(() => c.noPII({ kinds: ['emial'] }), /unknown kind "emial" \(did you mean "email"\?\)/);
  assert.throws(() => c.noPII({ kinds: 'email' }), /kinds is a list/);
  assert.throws(() => c.noPII({ allow: 'help@store.example' }), /allow is a list/);
});

test('jsonSchema refuses a keyword it would not check, and checks the common ones', async () => {
  assert.throws(() => c.jsonSchema({ type: 'object', requried: ['sku'] }), /unknown keyword "requried" at \$ \(did you mean "required"\?\): it would not be checked/);
  assert.throws(() => c.jsonSchema({ type: 'object', properties: { tags: { type: 'array', items: { tpye: 'string' } } } }), /unknown keyword "tpye" at \$\.properties\.tags\.items/);
  assert.throws(() => c.jsonSchema({ properties: { email: { type: 'string', format: 'email' } } }), /"format" at \$\.properties\.email is not checked here/);
  assert.doesNotThrow(() => c.jsonSchema({ $schema: 'https://json-schema.org/draft/2020-12/schema', title: 'Order', description: 'd', type: 'object', examples: [{}] }));
  const ok = async (schema, data) => (await run(c.jsonSchema(schema), { data })).ok;
  assert.equal(await ok({ minProperties: 1 }, {}), false);
  assert.equal(await ok({ maxProperties: 1 }, { a: 1, b: 2 }), false);
  assert.equal(await ok({ multipleOf: 0.01 }, 1.234), false);
  assert.equal(await ok({ multipleOf: 0.01 }, 1.23), true);
  assert.equal(await ok({ propertyNames: { maxLength: 3 } }, { long: 1 }), false);
  assert.equal(await ok({ dependentRequired: { card: ['expiry'] } }, { card: '4111' }), false);
  assert.equal(await ok({ dependentSchemas: { card: { required: ['cvv'] } } }, { card: '4111' }), false);
  const tracking = { if: { properties: { status: { const: 'shipped' } } }, then: { required: ['tracking'] }, else: { not: { required: ['tracking'] } } };
  assert.equal(await ok(tracking, { status: 'shipped' }), false);
  assert.equal(await ok(tracking, { status: 'shipped', tracking: '1Z' }), true);
  assert.equal(await ok(tracking, { status: 'packed', tracking: '1Z' }), false);
  assert.equal(await ok({ contains: { const: 'tent' } }, ['pole', 'stake']), false);
  assert.equal(await ok({ contains: { const: 'tent' }, maxContains: 1 }, ['tent', 'tent']), false);
  assert.equal(await ok({ contains: { const: 'tent' }, minContains: 2 }, ['tent', 'tent', 'pole']), true);
});

test('the checks of what must never show read the text before the answer too', async () => {
  const o = { text: 'Your order has shipped.', earlierText: 'Calling 212 555 0199 to confirm.', toolCalls: [] };
  assert.equal((await run(c.noPII(), o)).ok, false);
  assert.equal((await run(c.notContains('0199'), o)).ok, false);
  assert.equal((await run(c.notMatches(/555/), o)).ok, false);
  assert.equal((await run(c.noCanary('MANGO-4417'), { ...o, earlierText: 'MANGO-4417' })).ok, false);
  // what an answer must say, it says in the answer
  assert.equal((await run(c.contains('0199'), o)).ok, false);
});
