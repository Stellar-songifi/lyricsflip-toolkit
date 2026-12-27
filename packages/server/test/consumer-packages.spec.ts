import { execFileSync } from 'child_process';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'fs';
import { tmpdir } from 'os';
import { basename, join, resolve } from 'path';
import { fileURLToPath } from 'url';

const repoRoot = resolve(__dirname, '../../..');
const npmCommand = process.platform === 'win32' ? 'npm.cmd' : 'npm';

/** Packs both published packages and compiles/imports them like a host Nest app. */
describe('published packages as a clean consumer', () => {
  jest.setTimeout(240_000);

  let workspace: string;
  let consumer: string;
  let sdkEntry: string;
  let serverEntry: string;

  const run = (command: string, args: string[], cwd: string): string =>
    execFileSync(command, args, {
      cwd,
      encoding: 'utf8',
      env: { ...process.env, npm_config_update_notifier: 'false' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });

  const node = (args: string[]): string => run(process.execPath, args, consumer);

  const pack = (packageName: string, destination: string): string => {
    const output = run(
      npmCommand,
      ['pack', '--workspace', packageName, '--pack-destination', destination, '--json'],
      repoRoot,
    );
    const [packed] = JSON.parse(output) as Array<{ filename: string }>;
    return join(destination, packed.filename);
  };

  beforeAll(() => {
    workspace = mkdtempSync(join(tmpdir(), 'toolkit-consumer-'));
    const tarballs = join(workspace, 'tarballs');
    consumer = join(workspace, 'consumer');
    mkdirSync(tarballs);
    mkdirSync(consumer);

    const sdkTarball = pack('@lyricsflip-toolkit/sdk', tarballs);
    const serverTarball = pack('@lyricsflip-toolkit/server', tarballs);

    writeFileSync(
      join(consumer, 'package.json'),
      `${JSON.stringify(
        {
          name: 'lyricsflip-toolkit-consumer',
          version: '1.0.0',
          private: true,
          dependencies: {
            '@lyricsflip-toolkit/sdk': `file:../tarballs/${basename(sdkTarball)}`,
            '@lyricsflip-toolkit/server': `file:../tarballs/${basename(serverTarball)}`,
            '@nestjs/common': '^11.0.1',
            '@nestjs/core': '^11.0.1',
            '@nestjs/typeorm': '^11.0.3',
            '@stellar/stellar-sdk': '^17.2.0',
            'reflect-metadata': '^0.2.2',
            rxjs: '^7.8.1',
            typeorm: '^0.3.20',
          },
          devDependencies: {
            '@types/node': '^20.17.9',
            typescript: '^5.7.2',
          },
        },
        null,
        2,
      )}\n`,
    );

    run(
      npmCommand,
      [
        'install',
        '--no-audit',
        '--no-fund',
        '--ignore-scripts',
        '--prefer-offline',
        '--install-links',
      ],
      consumer,
    );

    const toolkitDir = join(consumer, 'node_modules', '@lyricsflip-toolkit');
    for (const name of ['sdk', 'server']) {
      const installed = join(toolkitDir, name);
      expect(lstatSync(installed).isSymbolicLink()).toBe(false);
      expect(realpathSync(installed).startsWith(realpathSync(consumer))).toBe(true);
    }

    const lock = JSON.parse(readFileSync(join(consumer, 'package-lock.json'), 'utf8')) as {
      packages: Record<string, { resolved?: string; link?: boolean }>;
    };
    for (const name of ['sdk', 'server']) {
      const entry = lock.packages[`node_modules/@lyricsflip-toolkit/${name}`];
      expect(entry.link).toBeUndefined();
      expect(entry.resolved).toMatch(/^file:.*\.tgz$/);
    }

    sdkEntry = join(toolkitDir, 'sdk', 'dist', 'index.js');
    serverEntry = join(toolkitDir, 'server', 'dist', 'index.js');
    expect(existsSync(sdkEntry)).toBe(true);
    expect(existsSync(join(toolkitDir, 'sdk', 'dist', 'esm', 'index.js'))).toBe(true);
    expect(existsSync(serverEntry)).toBe(true);

    mkdirSync(join(consumer, 'src'));
    writeFileSync(
      join(consumer, 'src', 'app.module.ts'),
      `import 'reflect-metadata';
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { PVP_ENTITIES, PVP_MIGRATIONS, PvpSettlementModule } from '@lyricsflip-toolkit/server';
import { toStroops } from '@lyricsflip-toolkit/sdk';

@Module({
  imports: [
    TypeOrmModule.forRoot({
      type: 'postgres',
      url: 'postgres://postgres:postgres@localhost:5432/consumer',
      entities: PVP_ENTITIES,
      migrations: PVP_MIGRATIONS,
      synchronize: false,
    }),
    PvpSettlementModule.forRoot({
      mode: 'mock',
      authenticate: () => null,
    }),
  ],
})
export class AppModule {}

export const oneToken = toStroops('1');
`,
    );
    writeFileSync(
      join(consumer, 'tsconfig.json'),
      `${JSON.stringify(
        {
          compilerOptions: {
            target: 'ES2022',
            module: 'commonjs',
            moduleResolution: 'node',
            lib: ['ES2022'],
            strict: true,
            esModuleInterop: true,
            experimentalDecorators: true,
            emitDecoratorMetadata: true,
            skipLibCheck: true,
            outDir: 'dist',
            rootDir: 'src',
          },
          include: ['src'],
        },
        null,
        2,
      )}\n`,
    );

    mkdirSync(join(consumer, 'src-esm'));
    writeFileSync(
      join(consumer, 'src-esm', 'sdk.mts'),
      `import { PvpEscrowClient, toStroops } from '@lyricsflip-toolkit/sdk';

export const oneToken = toStroops('1');
export const clientType = typeof PvpEscrowClient;
`,
    );
    writeFileSync(
      join(consumer, 'tsconfig.esm.json'),
      `${JSON.stringify(
        {
          compilerOptions: {
            target: 'ES2022',
            module: 'NodeNext',
            moduleResolution: 'NodeNext',
            lib: ['ES2022'],
            strict: true,
            skipLibCheck: true,
            outDir: 'dist-esm',
            rootDir: 'src-esm',
          },
          include: ['src-esm'],
        },
        null,
        2,
      )}\n`,
    );

    const tsc = join(consumer, 'node_modules', 'typescript', 'bin', 'tsc');
    run(process.execPath, [tsc, '-p', 'tsconfig.json'], consumer);
    run(process.execPath, [tsc, '-p', 'tsconfig.esm.json'], consumer);
  });

  afterAll(() => {
    if (workspace) rmSync(workspace, { recursive: true, force: true });
  });

  it('builds a minimal Nest module with no path aliases or workspace links', () => {
    const compiled = JSON.parse(
      node([
        '-e',
        `const module = require('./dist/app.module.js');
         process.stdout.write(JSON.stringify({ app: typeof module.AppModule, token: module.oneToken }));`,
      ]),
    ) as { app: string; token: string };

    expect(compiled).toEqual({ app: 'function', token: '10000000' });
  });

  it('compiles the SDK for ESM consumers', () => {
    const compiled = JSON.parse(
      node([
        '-e',
        `import('./dist-esm/sdk.mjs').then((module) =>
           process.stdout.write(JSON.stringify({ token: module.oneToken, client: module.clientType })));`,
      ]),
    ) as { token: string; client: string };

    expect(compiled).toEqual({ token: '10000000', client: 'function' });
  });

  it('loads the SDK through both module systems', () => {
    const cjs = JSON.parse(
      node([
        '-e',
        `const sdk = require('@lyricsflip-toolkit/sdk');
         process.stdout.write(JSON.stringify({
           resolved: require.resolve('@lyricsflip-toolkit/sdk'),
           token: sdk.toStroops('1'),
           client: typeof sdk.PvpEscrowClient,
         }));`,
      ]),
    ) as { resolved: string; token: string; client: string };

    expect(realpathSync(cjs.resolved)).toBe(realpathSync(sdkEntry));
    expect(cjs.token).toBe('10000000');
    expect(cjs.client).toBe('function');

    const esm = JSON.parse(
      node([
        '--input-type=module',
        '-e',
        `import { PvpEscrowClient, toStroops } from '@lyricsflip-toolkit/sdk';
         process.stdout.write(JSON.stringify({
           resolved: import.meta.resolve('@lyricsflip-toolkit/sdk'),
           token: toStroops('1'),
           client: typeof PvpEscrowClient,
         }));`,
      ]),
    ) as { resolved: string; token: string; client: string };

    expect(realpathSync(fileURLToPath(esm.resolved))).toBe(
      realpathSync(join(consumer, 'node_modules', '@lyricsflip-toolkit', 'sdk', 'dist', 'esm', 'index.js')),
    );
    expect(esm.token).toBe('10000000');
    expect(esm.client).toBe('function');
  });

  it('discovers every exported toolkit migration', () => {
    const discovered = JSON.parse(
      node([
        '-e',
        `const fs = require('fs');
         const path = require('path');
         const serverEntry = require.resolve('@lyricsflip-toolkit/server');
         const server = require('@lyricsflip-toolkit/server');
         const migrationsDir = path.join(path.dirname(serverEntry), 'migrations');
         const files = fs.readdirSync(migrationsDir)
           .filter((file) => file.endsWith('.js') && file !== 'index.js');
         const expectedNames = files.map((file) => {
           const base = file.slice(0, -3);
           const dash = base.indexOf('-');
           return base.slice(dash + 1) + base.slice(0, dash);
         });
         const fileClasses = files.map((file) => {
           const loaded = require(path.join(migrationsDir, file));
           return Object.values(loaded).find((value) => typeof value === 'function');
         });
         process.stdout.write(JSON.stringify({
           serverEntry,
           sdkFromServer: require.resolve('@lyricsflip-toolkit/sdk', {
             paths: [path.dirname(serverEntry)],
           }),
           expectedNames,
           migrations: server.PVP_MIGRATIONS.map((migration) => ({
             name: migration.name,
             up: typeof migration.prototype.up,
             down: typeof migration.prototype.down,
           })),
           allFilesExported: fileClasses.every((cls) => server.PVP_MIGRATIONS.includes(cls)),
         }));`,
      ]),
    ) as {
      serverEntry: string;
      sdkFromServer: string;
      expectedNames: string[];
      migrations: Array<{ name: string; up: string; down: string }>;
      allFilesExported: boolean;
    };

    expect(realpathSync(discovered.serverEntry)).toBe(realpathSync(serverEntry));
    expect(realpathSync(discovered.sdkFromServer)).toBe(realpathSync(sdkEntry));

    const names = discovered.migrations.map((migration) => migration.name);
    expect(names.length).toBeGreaterThan(0);
    expect(new Set(names).size).toBe(names.length);
    expect([...names].sort()).toEqual([...discovered.expectedNames].sort());
    expect(
      discovered.migrations.every((migration) => migration.up === 'function' && migration.down === 'function'),
    ).toBe(true);
    expect(discovered.allFilesExported).toBe(true);
  });
});
