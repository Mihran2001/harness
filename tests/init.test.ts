import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, test } from 'vitest';
import { loadConfig } from '../src/config.ts';
import { git, makeProject } from './helpers.ts';

// These tests run the built command. `npm test` builds it first.
const cli = path.join(import.meta.dirname, '..', 'dist', 'cli.js');

function harness(folder: string, ...args: string[]) {
  return spawnSync(process.execPath, [cli, ...args], { cwd: folder, encoding: 'utf8' });
}

/** A git repository with a package.json that has these scripts. */
function makeNpmProject(scripts?: Record<string, string>, lockfile = 'package-lock.json') {
  const folder = makeProject();
  git(folder, 'init', '-q');
  writeFileSync(path.join(folder, 'package.json'), JSON.stringify({ name: 'shop', scripts }));
  writeFileSync(path.join(folder, lockfile), '');
  return folder;
}

const readRules = (folder: string) => readFileSync(path.join(folder, 'CLAUDE.md'), 'utf8');

describe('harness init', () => {
  test('writes a valid harness.json from the scripts that exist', () => {
    const folder = makeNpmProject({ test: 'vitest', typecheck: 'tsc', deploy: 'npm publish' });
    const result = harness(folder, 'init');
    expect(result.status).toBe(0);
    expect(loadConfig(folder)).toEqual({
      setup: 'npm ci',
      verify: { quick: 'npm run typecheck', full: 'npm run typecheck && npm run test' },
      scripts: ['typecheck', 'test'],
      protected: ['.env*', 'migrations/**', '.github/**', 'harness.json'],
      maxBudgetUsd: 5,
    });
    expect(result.stderr).toContain('created harness.json');
    expect(result.stderr).toContain('The agent may not run: deploy');
  });

  test('lets the agent use verify, but lists the checks one by one', () => {
    const folder = makeNpmProject({ lint: 'eslint', test: 'vitest', verify: 'x' });
    harness(folder, 'init');
    const { verify, scripts } = loadConfig(folder);
    expect(verify).toEqual({ quick: 'npm run lint', full: 'npm run lint && npm run test' });
    expect(scripts).toEqual(['lint', 'test', 'verify']);
  });

  test('writes a short CLAUDE.md with the project’s name and commands', () => {
    const folder = makeNpmProject({ lint: 'eslint', test: 'vitest' });
    harness(folder, 'init');
    const text = readRules(folder);
    expect(text).toMatch(/^# shop\n/);
    expect(text).toContain('- `npm run lint`\n- `npm run test`\n');
    expect(text).not.toContain('{{');
    expect(text.split('\n').length).toBeLessThan(40);
  });

  test('never overwrites a file, and still creates the other one', () => {
    const folder = makeNpmProject({ test: 'vitest' });
    writeFileSync(path.join(folder, 'CLAUDE.md'), 'mine');
    const first = harness(folder, 'init');
    expect(first.status).toBe(0);
    expect(first.stderr).toContain('CLAUDE.md already exists and was not changed');
    expect(readRules(folder)).toBe('mine');

    writeFileSync(path.join(folder, 'harness.json'), 'mine too');
    const second = harness(folder, 'init');
    expect(second.status).toBe(0);
    expect(readFileSync(path.join(folder, 'harness.json'), 'utf8')).toBe('mine too');
    expect(second.stderr).not.toContain('created');
  });

  test('does not write through a link', () => {
    const folder = makeNpmProject({ test: 'vitest' });
    const target = path.join(makeProject(), 'elsewhere.md');
    symlinkSync(target, path.join(folder, 'CLAUDE.md'));
    expect(harness(folder, 'init').stderr).toContain('CLAUDE.md already exists');
    expect(() => readFileSync(target)).toThrow();
  });

  test('uses pnpm to install if the project does', () => {
    const folder = makeNpmProject({ test: 'vitest' }, 'pnpm-lock.yaml');
    harness(folder, 'init');
    expect(loadConfig(folder).setup).toBe('pnpm install --frozen-lockfile');
  });

  test.each([
    ['has no scripts', undefined],
    ['has only the test script that npm init writes', { test: 'echo "Error: no test specified" && exit 1' }],
  ])('writes an example to edit if the project %s', (_, scripts) => {
    const folder = makeNpmProject(scripts);
    const result = harness(folder, 'init');
    expect(result.status).toBe(0);
    expect(loadConfig(folder).verify.full).toBe('npm run lint && npm run typecheck && npm test');
    expect(result.stderr).toContain('edit the commands in harness.json');
  });

  test('works without a package.json and with a broken one', () => {
    const folder = makeProject();
    git(folder, 'init', '-q');
    expect(harness(folder, 'init').status).toBe(0);
    expect(readRules(folder)).toContain(`# ${path.basename(folder)}\n`);

    const broken = makeNpmProject();
    writeFileSync(path.join(broken, 'package.json'), '{');
    const result = harness(broken, 'init');
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('package.json');
    expect(() => readRules(broken)).toThrow();
  });

  test('works only in the root of a git repository', () => {
    const folder = makeNpmProject({ test: 'vitest' });
    mkdirSync(path.join(folder, 'src'));
    expect(harness(path.join(folder, 'src'), 'init').status).toBe(2);
    expect(harness(makeProject(), 'init').status).toBe(2);
    expect(harness(folder, 'init', 'extra').status).toBe(2);
  });
});

test('harness --version prints the version from package.json', () => {
  const file = path.join(import.meta.dirname, '..', 'package.json');
  const { version } = JSON.parse(readFileSync(file, 'utf8')) as { version: string };
  const result = harness(makeProject(), '--version');
  expect(result.stdout).toBe(`${version}\n`);
  expect(result.status).toBe(0);
});
