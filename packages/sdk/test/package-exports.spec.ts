import { execFileSync } from 'child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'fs';
import { tmpdir } from 'os';
import { join, resolve } from 'path';

/**
 * Resolves the built package by name from a scratch project, as a consumer
 * would, through both module systems.
 */
describe('SDK package exports', () => {
  let project: string;

  beforeAll(() => {
    project = mkdtempSync(join(tmpdir(), 'sdk-consumer-'));
    mkdirSync(join(project, 'node_modules/@lyricsflip-toolkit'), { recursive: true });
    symlinkSync(resolve(__dirname, '..'), join(project, 'node_modules/@lyricsflip-toolkit/sdk'), 'dir');
  });

  afterAll(() => rmSync(project, { recursive: true, force: true }));

  const run = (args: string[]) => execFileSync(process.execPath, args, { cwd: project, encoding: 'utf8' }).trim();
  const report = `process.stdout.write([resolved, toStroops('1'), typeof PvpEscrowClient].join('|'))`;

  it('gives require() the CommonJS build', () => {
    const output = run([
      '-e',
      `const { toStroops, PvpEscrowClient } = require('@lyricsflip-toolkit/sdk');
       const resolved = require.resolve('@lyricsflip-toolkit/sdk'); ${report}`,
    ]);
    expect(output).toMatch(/dist[\\/]index\.js\|10000000\|function$/);
  });

  it('gives import the ES module build', () => {
    const output = run([
      '--input-type=module',
      '-e',
      `import { toStroops, PvpEscrowClient } from '@lyricsflip-toolkit/sdk';
       const resolved = import.meta.resolve('@lyricsflip-toolkit/sdk'); ${report}`,
    ]);
    expect(output).toMatch(/dist\/esm\/index\.js\|10000000\|function$/);
  });

  it('keeps React Native (Metro) on the CommonJS build', () => {
    const output = run(['--conditions=react-native', '--input-type=module', '-e',
      `process.stdout.write(import.meta.resolve('@lyricsflip-toolkit/sdk'))`]);
    expect(output).toMatch(/dist\/index\.js$/);
  });
});
