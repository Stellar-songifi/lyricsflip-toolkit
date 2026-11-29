#!/usr/bin/env node
// Fails when the SDK's hand-written copies of pvp-escrow's types drift from the
// contract (#82).
//
//   stellar contract bindings typescript \
//     --wasm contracts/target/wasm32v1-none/release/pvp_escrow.wasm \
//     --output-dir /tmp/pvp-bindings --overwrite
//   node contracts/scripts/check-sdk-bindings.mjs /tmp/pvp-bindings/src/index.ts
//
// An optional second argument names the SDK client file to check.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const [generatedPath, clientArg] = process.argv.slice(2);
if (!generatedPath) {
  console.error('usage: check-sdk-bindings.mjs <generated src/index.ts> [pvp-escrow-client.ts]');
  process.exit(2);
}
const SDK_FILE = 'packages/sdk/src/pvp-escrow-client.ts';
const clientPath = clientArg ?? fileURLToPath(new URL(`../../${SDK_FILE}`, import.meta.url));

// Comments carry the contract's doc strings, which may contain anything.
const read = (path) =>
  readFileSync(path, 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');
const generated = read(generatedPath);
const sdk = read(clientPath);

/** The first capture group of `pattern`; a miss is an error, never a pass. */
function block(source, pattern, what) {
  const match = source.match(pattern);
  if (!match) {
    console.error(`::error::check-sdk-bindings could not find ${what}. Update the script if its shape changed.`);
    process.exit(2);
  }
  return match[1];
}

const matches = (source, pattern) => [...source.matchAll(pattern)];
const camel = (name) => name.replace(/_(\w)/g, (_, c) => c.toUpperCase());

/** How the SDK spells a generated binding type. */
function sdkType(type) {
  const wrapped = type.match(/^(Option|Array)<(.+)>$/);
  if (wrapped) return wrapped[1] === 'Option' ? `${sdkType(wrapped[2])} | null` : `${sdkType(wrapped[2])}[]`;
  const names = { u32: 'number', i128: 'Stroops', PotStatus: 'OnChainPotStatus' };
  return names[type] ?? type;
}

const fields = (source, name) =>
  new Map(
    matches(
      block(source, new RegExp(`export interface ${name} \\{([^}]*)\\}`), `interface ${name}`),
      /(\w+)\??\s*:\s*([^;\n]+);/g,
    ).map(([, field, type]) => [field, type.trim()]),
  );

const problems = [];

/** Compares two name → value maps and reports every difference against `constant`. */
function compare(constant, source, expected, actual) {
  for (const [key, value] of expected) {
    if (!actual.has(key)) problems.push(`${constant}: add \`${key}: ${value}\` (in the contract's ${source})`);
    else if (actual.get(key) !== value) {
      problems.push(`${constant}: \`${key}\` is \`${actual.get(key)}\`, but the contract's ${source} says \`${value}\``);
    }
  }
  for (const key of actual.keys()) {
    if (!expected.has(key)) problems.push(`${constant}: remove \`${key}\` (not in the contract's ${source})`);
  }
}

// Error codes.
const contractErrors = new Map(
  matches(
    block(generated, /export const Errors = \{([\s\S]*?)\n\}/, 'the generated Errors'),
    /(\d+)\s*:\s*\{\s*message\s*:\s*"(\w+)"\s*\}/g,
  ).map(([, code, name]) => [name, code]),
);
const sdkErrors = new Map(
  matches(
    block(sdk, /export const PvpEscrowError = \{([^}]*)\}/, 'PvpEscrowError'),
    /(\w+)\s*:\s*(\d+)/g,
  ).map(([, name, code]) => [name, code]),
);
compare('PvpEscrowError', 'Error enum', contractErrors, sdkErrors);

// Struct shapes. `omit` lists contract fields the SDK deliberately leaves out.
for (const [struct, constant, omit] of [
  // The caller of getPot already holds the pot id.
  ['Pot', 'OnChainPot', ['session_id']],
  ['Config', 'OnChainConfig', []],
]) {
  const expected = new Map(
    [...fields(generated, struct)]
      .filter(([name]) => !omit.includes(name))
      .map(([name, type]) => [camel(name), sdkType(type)]),
  );
  compare(constant, `${struct} struct`, expected, fields(sdk, constant));
}

// Pot status: the SDK decodes the contract's numbers by array position.
const contractStatuses = matches(
  block(generated, /export enum PotStatus \{([^}]*)\}/, 'the generated PotStatus'),
  /(\w+)\s*=\s*(\d+)/g,
)
  .sort((a, b) => a[2] - b[2])
  .map(([, name, value]) => [value, name.toLowerCase()]);
const quoted = (source) => matches(source, /'(\w+)'/g).map(([, name]) => name);
const union = quoted(block(sdk, /export type OnChainPotStatus =([^;]*);/, 'OnChainPotStatus'));
const array = quoted(block(sdk, /const STATUSES\b[^=]*=\s*\[([^\]]*)\]/, 'STATUSES'));
const positions = (names) => new Map(names.map((name, i) => [String(i), name]));
compare('STATUSES', 'PotStatus enum', new Map(contractStatuses), positions(array));
const named = (names) => new Map(names.map((name) => [name, name]));
compare('OnChainPotStatus', 'PotStatus enum', named(contractStatuses.map(([, name]) => name)), named(union));

if (problems.length > 0) {
  console.error(`The SDK has drifted from the contract. Update ${SDK_FILE}:`);
  for (const problem of problems) console.error(`::error file=${SDK_FILE}::${problem}`);
  process.exit(1);
}
console.log(`${SDK_FILE} matches the contract (${contractErrors.size} error codes, Pot, Config, PotStatus).`);
