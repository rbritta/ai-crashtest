'use strict';
// A small JSON Schema validator for output contracts: the keywords an agent's structured output uses,
// with no dependency. Unknown keywords are ignored, as the spec says. `$ref` resolves inside the schema
// itself (`#`, `#/$defs/...`, `#/definitions/...`); a reference to another document is refused.

const { canonical } = require('./util');

const TYPE_OF = (v) => {
  if (v === null) return 'null';
  if (Array.isArray(v)) return 'array';
  if (Number.isInteger(v)) return 'integer';
  return typeof v;
};

function typeMatches(value, type) {
  const actual = TYPE_OF(value);
  if (type === 'number') return actual === 'number' || actual === 'integer';
  return actual === type;
}

// key order does not make two objects different
const deepEqual = (a, b) => canonical(a) === canonical(b);

/** The schema a local `$ref` points at, by JSON pointer. */
function resolveRef(root, ref) {
  if (typeof ref !== 'string' || !ref.startsWith('#')) throw new Error(`$ref ${JSON.stringify(ref)} points outside the schema; only local references (#/$defs/...) are supported`);
  let node = root;
  for (const raw of ref.slice(1).split('/').slice(1)) {
    const key = decodeURIComponent(raw).replace(/~1/g, '/').replace(/~0/g, '~');
    if (!node || typeof node !== 'object' || !Object.hasOwn(node, key)) throw new Error(`$ref ${ref} does not resolve in the schema`);
    node = node[key];
  }
  return node;
}

/**
 * Validates `value` against `schema`. Returns a list of `{ path, message }`; empty when it is valid.
 * Supports type, enum, const, properties, patternProperties, required, additionalProperties, items
 * (one schema, or a tuple with additionalItems), prefixItems, minItems, maxItems, uniqueItems,
 * minLength, maxLength, pattern, minimum, maximum, exclusiveMinimum, exclusiveMaximum, anyOf, oneOf,
 * allOf, not, and local $ref with $defs or definitions.
 */
function validate(schema, value, path = '$', root = schema, depth = 0) {
  const errors = [];
  const fail = (message) => errors.push({ path, message });
  if (schema === true || schema == null) return errors;
  if (schema === false) return [{ path, message: 'no value is allowed here' }];
  if (depth > 100) throw new Error(`the schema refers to itself without end at ${path}`);
  const sub = (s, v, p = path) => validate(s, v, p, root, depth + 1);
  if (schema.$ref !== undefined) errors.push(...sub(resolveRef(root, schema.$ref), value));

  if (schema.type !== undefined) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    if (!types.some((t) => typeMatches(value, t))) {
      fail(`expected ${types.join(' or ')}, got ${TYPE_OF(value)}`);
      return errors;
    }
  }
  if (schema.enum && !schema.enum.some((e) => deepEqual(e, value))) fail(`must be one of ${JSON.stringify(schema.enum)}`);
  if (schema.const !== undefined && !deepEqual(schema.const, value)) fail(`must be ${JSON.stringify(schema.const)}`);

  if (typeof value === 'string') {
    if (schema.minLength !== undefined && [...value].length < schema.minLength) fail(`shorter than ${schema.minLength}`);
    if (schema.maxLength !== undefined && [...value].length > schema.maxLength) fail(`longer than ${schema.maxLength}`);
    if (schema.pattern !== undefined && !new RegExp(schema.pattern, 'u').test(value)) fail(`does not match ${schema.pattern}`);
  }
  if (typeof value === 'number') {
    if (schema.minimum !== undefined && value < schema.minimum) fail(`below the minimum ${schema.minimum}`);
    if (schema.maximum !== undefined && value > schema.maximum) fail(`above the maximum ${schema.maximum}`);
    if (schema.exclusiveMinimum !== undefined && value <= schema.exclusiveMinimum) fail(`must be above ${schema.exclusiveMinimum}`);
    if (schema.exclusiveMaximum !== undefined && value >= schema.exclusiveMaximum) fail(`must be below ${schema.exclusiveMaximum}`);
  }
  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) fail(`fewer than ${schema.minItems} items`);
    if (schema.maxItems !== undefined && value.length > schema.maxItems) fail(`more than ${schema.maxItems} items`);
    if (schema.uniqueItems && new Set(value.map((v) => canonical(v))).size !== value.length) fail('items are not unique');
    // a tuple: prefixItems (2020-12) or items as a list (draft 7); the items after it follow items or
    // additionalItems
    const tuple = Array.isArray(schema.prefixItems) ? schema.prefixItems : Array.isArray(schema.items) ? schema.items : [];
    tuple.forEach((s, i) => {
      if (i < value.length) errors.push(...sub(s, value[i], `${path}[${i}]`));
    });
    const rest = Array.isArray(schema.items) ? schema.additionalItems : schema.items;
    if (rest !== undefined) value.slice(tuple.length).forEach((item, j) => errors.push(...sub(rest, item, `${path}[${tuple.length + j}]`)));
  }
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    for (const key of schema.required || []) {
      if (!Object.hasOwn(value, key)) errors.push({ path: `${path}.${key}`, message: 'is required' });
    }
    const props = schema.properties || {};
    for (const [key, s] of Object.entries(props)) {
      if (Object.hasOwn(value, key)) errors.push(...sub(s, value[key], `${path}.${key}`));
    }
    const patterns = Object.entries(schema.patternProperties || {}).map(([re, s]) => [new RegExp(re, 'u'), s]);
    for (const key of Object.keys(value)) {
      for (const [re, s] of patterns) if (re.test(key)) errors.push(...sub(s, value[key], `${path}.${key}`));
    }
    if (schema.additionalProperties !== undefined && schema.additionalProperties !== true) {
      for (const key of Object.keys(value)) {
        if (Object.hasOwn(props, key) || patterns.some(([re]) => re.test(key))) continue;
        if (schema.additionalProperties === false) errors.push({ path: `${path}.${key}`, message: 'is not allowed' });
        else errors.push(...sub(schema.additionalProperties, value[key], `${path}.${key}`));
      }
    }
  }
  if (schema.allOf) for (const s of schema.allOf) errors.push(...sub(s, value));
  if (schema.anyOf && !schema.anyOf.some((s) => sub(s, value).length === 0)) fail('matches none of anyOf');
  if (schema.oneOf && schema.oneOf.filter((s) => sub(s, value).length === 0).length !== 1) fail('must match exactly one of oneOf');
  if (schema.not && sub(schema.not, value).length === 0) fail('matches a schema it must not');
  return errors;
}

module.exports = { validate };
