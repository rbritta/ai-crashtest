'use strict';
// A small JSON Schema validator for output contracts: the keywords an agent's structured output uses,
// with no dependency. The spec says to ignore an unknown keyword; here a keyword this validator does not
// check is refused when the check is made (checkSchema), since a misspelled "requried" would otherwise
// switch a rule off without a word. `$ref` resolves inside the schema itself (`#`, `#/$defs/...`,
// `#/definitions/...`); a reference to another document is refused.

const { canonical, closest } = require('./util');

// what validate() checks, and what only describes (titles, examples)
const CHECKED = ['type', 'enum', 'const', 'properties', 'patternProperties', 'additionalProperties', 'required', 'minProperties', 'maxProperties', 'propertyNames', 'dependentRequired', 'dependentSchemas', 'items', 'prefixItems', 'additionalItems', 'contains', 'minContains', 'maxContains', 'minItems', 'maxItems', 'uniqueItems', 'minLength', 'maxLength', 'pattern', 'minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum', 'multipleOf', 'allOf', 'anyOf', 'oneOf', 'not', 'if', 'then', 'else', '$ref', '$defs', 'definitions'];
const ANNOTATIONS = ['$schema', '$id', '$comment', 'title', 'description', 'default', 'examples', 'readOnly', 'writeOnly', 'deprecated'];
const KNOWN = new Set([...CHECKED, ...ANNOTATIONS]);
const ONE = ['additionalProperties', 'propertyNames', 'additionalItems', 'contains', 'not', 'if', 'then', 'else'];
const MANY = ['allOf', 'anyOf', 'oneOf', 'prefixItems'];
const BY_NAME = ['properties', 'patternProperties', 'dependentSchemas', '$defs', 'definitions'];

/**
 * Throws on a keyword validate() would not check, anywhere in the schema, naming where it is and the
 * keyword it was probably meant to be. `format` is refused too: it is not checked here, so give a pattern.
 */
function checkSchema(schema, at = '$') {
  if (typeof schema === 'boolean') return;
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) throw new Error(`the schema at ${at} is not an object`);
  for (const key of Object.keys(schema)) {
    if (KNOWN.has(key)) continue;
    if (key === 'format') throw new Error(`"format" at ${at} is not checked here; describe the value with a pattern instead`);
    const near = closest(key, [...KNOWN]);
    throw new Error(`unknown keyword "${key}" at ${at}${near ? ` (did you mean "${near}"?)` : ''}: it would not be checked`);
  }
  for (const k of ONE) if (schema[k] !== undefined) checkSchema(schema[k], `${at}.${k}`);
  for (const k of MANY) if (Array.isArray(schema[k])) schema[k].forEach((s, i) => checkSchema(s, `${at}.${k}[${i}]`));
  for (const k of BY_NAME) for (const [name, s] of Object.entries(schema[k] || {})) checkSchema(s, `${at}.${k}.${name}`);
  if (schema.items !== undefined) (Array.isArray(schema.items) ? schema.items : [schema.items]).forEach((s, i) => checkSchema(s, `${at}.items${Array.isArray(schema.items) ? `[${i}]` : ''}`));
}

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
 * Supports type, enum, const, properties, patternProperties, required, additionalProperties,
 * minProperties, maxProperties, propertyNames, dependentRequired, dependentSchemas, items (one schema, or a
 * tuple with additionalItems), prefixItems, contains with minContains and maxContains, minItems, maxItems,
 * uniqueItems, minLength, maxLength, pattern, minimum, maximum, exclusiveMinimum, exclusiveMaximum,
 * multipleOf, anyOf, oneOf, allOf, not, if/then/else, and local $ref with $defs or definitions.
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
    if (schema.multipleOf !== undefined) {
      const q = value / schema.multipleOf;
      if (Math.abs(q - Math.round(q)) > 1e-9) fail(`not a multiple of ${schema.multipleOf}`);
    }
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
    if (schema.contains !== undefined) {
      const hits = value.filter((item, i) => sub(schema.contains, item, `${path}[${i}]`).length === 0).length;
      const min = schema.minContains ?? 1;
      if (hits < min) fail(`fewer than ${min} item(s) match contains`);
      if (schema.maxContains !== undefined && hits > schema.maxContains) fail(`more than ${schema.maxContains} item(s) match contains`);
    }
  }
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    for (const key of schema.required || []) {
      if (!Object.hasOwn(value, key)) errors.push({ path: `${path}.${key}`, message: 'is required' });
    }
    const count = Object.keys(value).length;
    if (schema.minProperties !== undefined && count < schema.minProperties) fail(`fewer than ${schema.minProperties} properties`);
    if (schema.maxProperties !== undefined && count > schema.maxProperties) fail(`more than ${schema.maxProperties} properties`);
    if (schema.propertyNames !== undefined) for (const key of Object.keys(value)) errors.push(...sub(schema.propertyNames, key, `${path}.${key} (name)`));
    for (const [key, needs] of Object.entries(schema.dependentRequired || {})) {
      if (!Object.hasOwn(value, key)) continue;
      for (const other of needs) if (!Object.hasOwn(value, other)) errors.push({ path: `${path}.${other}`, message: `is required when ${key} is there` });
    }
    for (const [key, s] of Object.entries(schema.dependentSchemas || {})) if (Object.hasOwn(value, key)) errors.push(...sub(s, value));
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
  if (schema.if !== undefined) {
    const branch = sub(schema.if, value).length === 0 ? schema.then : schema.else;
    if (branch !== undefined) errors.push(...sub(branch, value));
  }
  return errors;
}

module.exports = { validate, checkSchema };
