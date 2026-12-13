'use strict';
// A small JSON Schema validator for output contracts: the keywords an agent's structured output uses,
// with no dependency. Unknown keywords are ignored, as the spec says.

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

const deepEqual = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/**
 * Validates `value` against `schema`. Returns a list of `{ path, message }`; empty when it is valid.
 * Supports type, enum, const, properties, required, additionalProperties, items, minItems, maxItems,
 * uniqueItems, minLength, maxLength, pattern, minimum, maximum, exclusiveMinimum, exclusiveMaximum,
 * anyOf, oneOf, allOf and not.
 */
function validate(schema, value, path = '$') {
  const errors = [];
  const fail = (message) => errors.push({ path, message });
  if (schema === true || schema == null) return errors;
  if (schema === false) return [{ path, message: 'no value is allowed here' }];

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
    if (schema.uniqueItems && new Set(value.map((v) => JSON.stringify(v))).size !== value.length) fail('items are not unique');
    if (schema.items && typeof schema.items === 'object') {
      value.forEach((item, i) => errors.push(...validate(schema.items, item, `${path}[${i}]`)));
    }
  }
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    for (const key of schema.required || []) {
      if (!Object.hasOwn(value, key)) errors.push({ path: `${path}.${key}`, message: 'is required' });
    }
    const props = schema.properties || {};
    for (const [key, sub] of Object.entries(props)) {
      if (Object.hasOwn(value, key)) errors.push(...validate(sub, value[key], `${path}.${key}`));
    }
    if (schema.additionalProperties !== undefined && schema.additionalProperties !== true) {
      for (const key of Object.keys(value)) {
        if (Object.hasOwn(props, key)) continue;
        if (schema.additionalProperties === false) errors.push({ path: `${path}.${key}`, message: 'is not allowed' });
        else errors.push(...validate(schema.additionalProperties, value[key], `${path}.${key}`));
      }
    }
  }
  if (schema.allOf) for (const sub of schema.allOf) errors.push(...validate(sub, value, path));
  if (schema.anyOf && !schema.anyOf.some((sub) => validate(sub, value, path).length === 0)) fail('matches none of anyOf');
  if (schema.oneOf && schema.oneOf.filter((sub) => validate(sub, value, path).length === 0).length !== 1) fail('must match exactly one of oneOf');
  if (schema.not && validate(schema.not, value, path).length === 0) fail('matches a schema it must not');
  return errors;
}

module.exports = { validate };
