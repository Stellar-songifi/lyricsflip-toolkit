import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';

const registry = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const schema = JSON.parse(readFileSync(new URL('../pvp-escrow/deployments.schema.json', import.meta.url)));
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
assert(isObject(registry) && isObject(registry.deployments), 'Expected a deployments map');
for (const key of Object.keys(registry)) {
  assert(Object.hasOwn(schema.properties, key), 'Unexpected registry key: ' + key);
}
const map = schema.properties.deployments;
const rule = map.patternProperties[map.propertyNames.pattern];
for (const [network, record] of Object.entries(registry.deployments)) {
  assert(new RegExp(map.propertyNames.pattern).test(network), 'Invalid network: ' + network);
  assert(isObject(record) && record.network === network, network + ': inconsistent network');
  for (const key of rule.required) assert(record[key], network + ': missing ' + key);
  for (const [key, value] of Object.entries(record)) {
    const field = rule.properties[key];
    assert(Object.hasOwn(rule.properties, key) && typeof value === 'string' &&
      (!field.pattern || new RegExp(field.pattern).test(value)), network + ': invalid ' + key);
  }
}
console.log('Validated deployments:', Object.keys(registry.deployments).length);
