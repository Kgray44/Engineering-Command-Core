// Worker-safe validator for the strict structured-output subset used by capability schemas.
const types = {
  object: value => value !== null && typeof value === 'object' && !Array.isArray(value),
  array: Array.isArray, string: value => typeof value === 'string', integer: Number.isSafeInteger,
  number: Number.isFinite, boolean: value => typeof value === 'boolean', null: value => value === null,
};
const supported = new Set(['type', 'properties', 'required', 'additionalProperties', 'items', 'enum', 'const', 'anyOf',
  'minLength', 'maxLength', 'minItems', 'maxItems', 'minimum', 'maximum', 'pattern', 'description', 'title']);

export function compileSchema(schema, strictOutput = false, depth = 0) {
  if (depth > 12 || !types.object(schema) || Object.keys(schema).some(key => !supported.has(key))) {
    throw new TypeError('Unsupported intelligence JSON schema');
  }
  const names = schema.type === undefined ? [] : [].concat(schema.type);
  if (names.some(name => !Object.hasOwn(types, name))) throw new TypeError('Unsupported JSON schema type');
  const properties = Object.entries(schema.properties ?? {}).map(([name, child]) =>
    [name, compileSchema(child, strictOutput, depth + 1)]);
  const required = schema.required ?? [];
  if (names.includes('object') && strictOutput && (schema.additionalProperties !== false ||
      required.length !== properties.length || properties.some(([name]) => !required.includes(name)))) {
    throw new TypeError('Structured output objects require every property and forbid extra properties');
  }
  const items = schema.items && compileSchema(schema.items, strictOutput, depth + 1);
  const variants = schema.anyOf?.map(child => compileSchema(child, strictOutput, depth + 1));
  const pattern = schema.pattern === undefined ? null : new RegExp(schema.pattern, 'u');
  return function validate(value) {
    if (names.length && !names.some(name => types[name](value))) return false;
    if (schema.enum && !schema.enum.includes(value)) return false;
    if (Object.hasOwn(schema, 'const') && schema.const !== value) return false;
    if (variants && !variants.some(test => test(value))) return false;
    if (typeof value === 'string') {
      const length = [...value].length;
      return !(length < schema.minLength || length > schema.maxLength || (pattern && !pattern.test(value)));
    }
    if (typeof value === 'number') return !(value < schema.minimum || value > schema.maximum);
    if (Array.isArray(value)) return !(value.length < schema.minItems || value.length > schema.maxItems) &&
      (!items || value.every(items));
    if (!types.object(value)) return true;
    if (!required.every(name => Object.hasOwn(value, name))) return false;
    if (schema.additionalProperties === false && Object.keys(value).some(name =>
      !properties.some(([known]) => known === name))) return false;
    return properties.every(([name, check]) => !Object.hasOwn(value, name) || check(value[name]));
  };
}
