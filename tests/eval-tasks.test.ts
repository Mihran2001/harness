import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { describe, expect, test } from 'vitest';
import { checkTasks } from '../src/eval/check.ts';
import { evaluate, HIDDEN, makeEval, type Options } from './fake-eval.ts';
import { git } from './helpers.ts';

describe('--check', () => {
  async function checkAll(options: Options) {
    const { file, home, repo } = makeEval(options);
    const messages: string[] = [];
    const signal = new AbortController().signal;
    const code = await checkTasks({ file, home, signal, report: (text) => messages.push(text) });
    expect(git(repo, 'status', '--porcelain')).toBe('');
    return { code, text: messages.join('\n') };
  }

  test('accepts a task whose tests fail before the real fix and pass after it', async () => {
    const { code, text } = await checkAll({});
    expect(code).toBe(0);
    expect(text).toContain('greeting: ok');
  });

  test('rejects hidden tests that already pass at the start', async () => {
    const { code, text } = await checkAll({ hidden: 'true' });
    expect(code).toBe(1);
    expect(text).toContain('already pass');
  });

  test('rejects hidden tests that fail with the real fix', async () => {
    const { code, text } = await checkAll({ hidden: 'false' });
    expect(code).toBe(1);
    expect(text).toContain('fail with the real fix');
  });

  test('rejects a project whose own checks fail at the start', async () => {
    const { code, text } = await checkAll({ full: 'test -f done.txt' });
    expect(code).toBe(1);
    expect(text).toContain('checks fail at the starting commit');
  });

  test('rejects a real fix that breaks the project’s checks', async () => {
    const { code, text } = await checkAll({ full: 'test ! -f done.txt' });
    expect(code).toBe(1);
    expect(text).toContain('checks fail with the real fix');
  });
});

describe('the eval file', () => {
  test('lists every problem with its field', async () => {
    const { file, home, content, save } = makeEval();
    Object.assign(content.tasks[0] ?? {}, { request: ' ', tests: [], extra: 1 });
    save();
    await expect(evaluate({ file, home })).rejects.toThrow(/tasks\[0\][^]*tasks\[0\]/);
  });

  test('refuses unknown commits, unknown test files and repeated names', async () => {
    const { file, home, content, save } = makeEval();
    const [task] = content.tasks;
    if (!task) throw new Error('no task');
    const { start } = task;
    task.start = 'abcdef1';
    save();
    await expect(evaluate({ file, home })).rejects.toThrow('abcdef1');
    task.start = start;
    task.tests = ['tests/nope.sh'];
    save();
    await expect(evaluate({ file, home })).rejects.toThrow('tests/nope.sh');
    task.tests = [HIDDEN];
    content.tasks.push({ ...task });
    save();
    await expect(evaluate({ file, home })).rejects.toThrow('greeting');
  });

  test('refuses names and test paths that would leave their folder', async () => {
    const { file, home, content, save } = makeEval();
    const [task] = content.tasks;
    if (!task) throw new Error('no task');
    task.name = '../x';
    save();
    await expect(evaluate({ file, home })).rejects.toThrow('name');
    task.name = 'greeting';
    task.tests = ['../../outside.sh'];
    save();
    await expect(evaluate({ file, home })).rejects.toThrow('tests');
  });
});

describe('the command line', () => {
  const cli = path.join(import.meta.dirname, '..', 'dist', 'cli.js');
  const harness = (folder: string, ...args: string[]) =>
    spawnSync(process.execPath, [cli, ...args], {
      cwd: folder,
      encoding: 'utf8',
      env: { ...process.env, HOME: folder },
    });

  test('checks the tasks of a file in the current folder', () => {
    const { home } = makeEval();
    const result = harness(home, 'eval', 'tasks.json', '--check');
    expect(result.stderr).toContain('greeting: ok');
    expect(result.status).toBe(0);
  });

  test.each([
    [['eval'], 'No eval file'],
    [['eval', 'tasks.json', '--check', '--continue'], 'not both'],
    [['eval', 'tasks.json', '--quick'], '--quick does not work'],
    [['run', 'a task', '--check'], '--check does not work'],
    [['eval', 'missing.json', '--check'], 'could not be read'],
  ])('refuses %j', (args, message) => {
    const result = harness(makeEval().home, ...args);
    expect(result.stderr).toContain(message);
    expect(result.status).toBe(2);
  });
});
