import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, test, vi } from 'vitest';
import { makeProject, makeRepo, validConfig } from './helpers.ts';

// These tests run the built command. `npm test` builds it first.
const cli = path.join(import.meta.dirname, '..', 'dist', 'cli.js');

function harness(folder: string, ...args: string[]) {
  return spawnSync(process.execPath, [cli, ...args], { cwd: folder, encoding: 'utf8' });
}

function withFull(full: string) {
  return { ...validConfig, verify: { ...validConfig.verify, full } };
}

describe('harness check', () => {
  test('runs verify.full and exits 0 when it passes', () => {
    const result = harness(makeProject(validConfig), 'check');
    expect(result.stdout).toBe('full-ran\n');
    expect(result.stderr).toContain('verify.full passed');
    expect(result.status).toBe(0);
  });

  test('runs only verify.quick with --quick', () => {
    const result = harness(makeProject(validConfig), 'check', '--quick');
    expect(result.stdout).toBe('quick-ran\n');
    expect(result.stderr).toContain('verify.quick passed');
    expect(result.status).toBe(0);
  });

  test('exits 1 and reports the original code when the command fails', () => {
    const result = harness(makeProject(withFull('echo broken >&2; exit 7')), 'check');
    expect(result.stderr).toContain('broken');
    expect(result.stderr).toContain('verify.full failed with exit code 7');
    expect(result.status).toBe(1);
  });

  test('exits 1 when the command is killed by a signal', () => {
    const result = harness(makeProject(withFull('kill -KILL $$')), 'check');
    expect(result.stderr).toContain('verify.full was stopped by SIGKILL');
    expect(result.status).toBe(1);
  });

  test('stops at the first failing part of a chained command', () => {
    const result = harness(makeProject(withFull('echo one && false && echo two')), 'check');
    expect(result.stdout).toBe('one\n');
    expect(result.status).toBe(1);
  });

  test('runs the command in the current folder', () => {
    const folder = makeProject(withFull('pwd -P'));
    expect(harness(folder, 'check').stdout).toBe(`${realpathSync(folder)}\n`);
  });

  test('shows output while the command is still running', async () => {
    // The command cannot finish until the test has seen its first line.
    const folder = makeProject(
      withFull('echo first; until [ -f seen ]; do sleep 0.05; done; echo second'),
    );
    const child = spawn(process.execPath, [cli, 'check'], {
      cwd: folder,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const closed = once(child, 'close');
    let output = '';
    child.stdout.on('data', (chunk: Buffer) => {
      output += chunk.toString();
      if (output === 'first\n') writeFileSync(path.join(folder, 'seen'), '');
    });
    expect(await closed).toEqual([0, null]);
    expect(output).toBe('first\nsecond\n');
  });

  test('exits 2 without a stack trace when harness.json is missing', () => {
    const result = harness(makeProject(), 'check');
    expect(result.stderr).toContain('harness.json was not found');
    expect(result.stderr).not.toMatch(/^\s+at /m);
    expect(result.status).toBe(2);
  });

  test('exits 2 and runs nothing when harness.json is invalid', () => {
    const result = harness(makeProject({ ...validConfig, extra: true }), 'check');
    expect(result.stderr).toContain('extra: unknown field');
    expect(result.stdout).toBe('');
    expect(result.status).toBe(2);
  });
});

test('harness run --unattended refuses to start outside the container', () => {
  const repo = makeRepo(validConfig);
  const result = harness(repo, 'run', 'Say hello', '--unattended');
  expect(result.status).toBe(2);
  expect(result.stderr).toContain('not the harness container');
  expect(result.stderr).toContain('harness box');
  expect(existsSync(path.join(repo, '.harness'))).toBe(false);
});

describe('usage', () => {
  test.each([
    { name: 'no command', args: [] },
    { name: 'an unknown command', args: ['chekc'] },
    { name: 'an unknown option', args: ['check', '--fast'] },
    { name: 'an extra argument', args: ['check', 'extra'] },
    { name: 'run without a task', args: ['run'] },
    { name: 'run with a blank task', args: ['run', ' '] },
    { name: 'run with an unquoted task', args: ['run', 'fix', 'it'] },
    { name: 'check with --pr', args: ['check', '--pr'] },
    { name: 'list with an argument', args: ['list', 'x'] },
    { name: 'resume without an id', args: ['resume'] },
    { name: 'clean without an id', args: ['clean'] },
    { name: 'check with --unattended', args: ['check', '--unattended'] },
    { name: 'box without a task', args: ['box'] },
    { name: 'box with a task and --check', args: ['box', 'x', '--check'] },
    { name: 'box with --pr', args: ['box', 'x', '--pr'] },
    { name: 'resume with --quick', args: ['resume', 'x', '--quick'] },
  ])('exits 2 and shows usage for $name', ({ args }) => {
    const result = harness(makeProject(validConfig), ...args);
    expect(result.stderr).toContain('Usage: harness check [--quick]');
    expect(result.stdout).toBe('');
    expect(result.status).toBe(2);
  });

  test('--help shows usage and exits 0', () => {
    const result = harness(makeProject(), '--help');
    expect(result.stdout).toContain('Usage: harness check [--quick]');
    expect(result.status).toBe(0);
  });
});

describe('harness run', () => {
  // Setup fails in these tests, so the real agent is never called.
  function failingRun(env: NodeJS.ProcessEnv) {
    const home = makeProject();
    return spawnSync(process.execPath, [cli, 'run', 'a task'], {
      cwd: makeRepo({ ...validConfig, setup: 'exit 3' }),
      encoding: 'utf8',
      env: { PATH: process.env['PATH'], HOME: home, ...env },
    });
  }

  test('warns about an API key without showing it', () => {
    const result = failingRun({ ANTHROPIC_API_KEY: 'secret-value' });
    expect(result.stderr).toContain('ANTHROPIC_API_KEY is set');
    expect(result.stderr).not.toContain('secret-value');
    expect(result.stderr).toContain('setup failed with exit code 3');
    expect(result.status).toBe(1);
  });

  test('gives no key warning when no key is set', () => {
    expect(failingRun({}).stderr).not.toContain('billed');
  });

  test('exits 2 outside a git repository', () => {
    const result = harness(makeProject(validConfig), 'run', 'a task');
    expect(result.stderr).toContain('is not in a git repository');
    expect(result.status).toBe(2);
  });
});

describe('Ctrl+C', () => {
  /** Starts a command that never ends by itself, then interrupts only the harness. */
  async function interrupt(folder: string, args: string[]) {
    const home = makeProject();
    const child = spawn(process.execPath, [cli, ...args], {
      cwd: folder,
      stdio: 'ignore',
      env: { ...process.env, HOME: home },
    });
    const closed = once(child, 'close');
    const file = path.join(folder, 'pid');
    while (!existsSync(file) || readFileSync(file, 'utf8') === '') {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    child.kill('SIGINT');
    return { exit: await closed, pid: Number(readFileSync(file, 'utf8')) };
  }

  function isAlive(pid: number): boolean {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  }

  test('stops the children of a run, saves its state and exits 3', async () => {
    const folder = makeRepo({
      ...validConfig,
      // The sleep is a grandchild, so stopping only the shell would leave it running.
      setup: `sh -c 'echo $$ > "$PID_FILE.tmp"; mv "$PID_FILE.tmp" "$PID_FILE"; sleep 60; true'; true`,
    });
    vi.stubEnv('PID_FILE', path.join(folder, 'pid'));
    const { exit, pid } = await interrupt(folder, ['run', 'a task']);
    vi.unstubAllEnvs();
    expect(exit).toEqual([3, null]);
    expect(isAlive(pid)).toBe(false);
    const [id = ''] = readdirSync(path.join(folder, '.harness/runs'));
    const state = readFileSync(path.join(folder, '.harness/runs', id, 'state.json'), 'utf8');
    expect(JSON.parse(state)).toMatchObject({ status: 'stopped', step: 'setup' });
  });

  test('makes harness check exit 3', async () => {
    const folder = makeProject(withFull('echo $$ > pid; exec sleep 60'));
    const { exit, pid } = await interrupt(folder, ['check']);
    expect(exit).toEqual([3, null]);
    expect(isAlive(pid)).toBe(false);
  });
});

test('list and clean work from the command line', () => {
  const folder = makeRepo();
  expect(harness(folder, 'list').stdout).toContain('No runs');
  const result = harness(folder, 'clean', '20260101-000000-abcd');
  expect(result.stderr).toContain('no run');
  expect(result.status).toBe(2);
});
