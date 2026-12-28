import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, test } from 'vitest';
import { evaluate, HIDDEN, makeEval, writes, type Fake } from './fake-eval.ts';
import { git } from './helpers.ts';

describe('harness eval', () => {
  test('runs both sides three times and reports pass rate, time and cost', async () => {
    const { file, home } = makeEval();
    const result = await evaluate({ file, home });
    expect(result.code).toBe(0);
    expect(result.requests.map(({ step }) => step)).toEqual(
      [1, 2, 3].flatMap(() => ['plan', 'implement', 'plain']),
    );
    expect(result.report).toMatch(/\| greeting \| harness \| 3 of 3 \| 3 of 3 \| \d+s \| \$0\.30 \|/);
    expect(result.report).toMatch(/\| greeting \| plain \| 3 of 3 \| 3 of 3 \| \d+s \| \$0\.20 \|/);
    expect(result.report).toContain('$1.50');
    expect(result.report).toContain('approved automatically');
    expect(result.text).toContain('report.md');
  });

  test('links to the saved logs and changes of every run', async () => {
    const { file, home } = makeEval();
    const { folder, report } = await evaluate({ file, home });
    const links = [...report.matchAll(/\]\((runs\/[^)]+)\)/g)].map(([, link = '']) => link);
    expect(links).toHaveLength(6);
    for (const link of links) {
      const files = readdirSync(path.join(folder, link));
      expect(files).toEqual(expect.arrayContaining(['agent.log', 'changes.patch', 'hidden-tests.log']));
      const patch = readFileSync(path.join(folder, link, 'changes.patch'), 'utf8');
      expect(patch).toContain('done.txt');
      expect(patch).not.toContain(HIDDEN);
    }
    expect(existsSync(path.join(folder, links[0] ?? '', 'harness', 'events.jsonl'))).toBe(true);
  });

  test('hides the tests, the real fix and the history from the agent', async () => {
    const { repo, file, home, content } = makeEval();
    const seen: boolean[] = [];
    const look: Fake = (request) => {
      seen.push(existsSync(path.join(request.folder, HIDDEN)));
      expect(git(request.folder, 'log', '--all', '--format=%s')).not.toContain('real fix');
      expect(() => git(request.folder, 'cat-file', '-e', content.tasks[0]?.solution ?? '')).toThrow();
      expect(git(request.folder, 'remote')).toBe('');
      return writes('done.txt')(request);
    };
    const before = git(repo, 'for-each-ref');
    const { code } = await evaluate({ file, home, implement: look, plain: look });
    expect(code).toBe(0);
    expect(seen).toEqual(Array(6).fill(false));
    expect(git(repo, 'for-each-ref')).toBe(before);
    expect(git(repo, 'status', '--porcelain')).toBe('');
    expect(existsSync(path.join(repo, '.harness'))).toBe(false);
  });

  test('gives both sides the same request, tools, protection and money limit', async () => {
    const { file, home } = makeEval({ limit: 0.7 });
    const refused: boolean[] = [];
    const look: Fake = (request) => {
      for (const name of ['.env', 'a.txt']) {
        refused.push(request.refuseEdit(path.join(request.folder, name)) !== undefined);
      }
      return writes('done.txt')(request);
    };
    const { requests } = await evaluate({ file, home, implement: look, plain: look });
    const [planning, implementing, plain] = requests;
    expect(plain?.prompt).toContain('Please say hello');
    expect(plain?.tools).toEqual(implementing?.tools);
    expect(plain?.allowedTools).toEqual(implementing?.allowedTools);
    expect(plain?.maxBudgetUsd).toBe(0.7);
    expect(planning?.maxBudgetUsd).toBe(0.7);
    expect(plain?.maxTurns).toBe((planning?.maxTurns ?? 0) + 3 * (implementing?.maxTurns ?? 0));
    expect(refused).toEqual(Array(6).fill([true, false]).flat());
  });

  test('gives both sides the same list of npm scripts', async () => {
    const { file, home } = makeEval({ extra: { rounds: 1 }, config: { scripts: ['lint'] } });
    const { requests } = await evaluate({ file, home });
    const [, implementing, plain] = requests;
    expect(plain?.allowedTools).toContain('Bash(npm run lint *)');
    expect(plain?.allowedTools).toEqual(implementing?.allowedTools);
    expect(plain?.prompt).toContain('Your only shell command is `npm run lint`.');
  });

  test('deletes the working copies', async () => {
    const { file, home } = makeEval();
    const { requests } = await evaluate({ file, home });
    for (const { folder } of requests) expect(existsSync(folder)).toBe(false);
  });
});

describe('what counts as a pass', () => {
  test('only the hidden tests decide, and the full checks are shown next to them', async () => {
    const { file, home } = makeEval();
    const both: Fake = (request) => {
      writes('broken.txt')(request);
      return writes('done.txt')(request);
    };
    const { report } = await evaluate({ file, home, plain: both });
    expect(report).toMatch(/\| greeting \| plain \| 3 of 3 \| 0 of 3 \|/);
  });

  test('a wrong solution fails', async () => {
    const { file, home } = makeEval();
    const { code, report } = await evaluate({ file, home, plain: writes('other.txt') });
    expect(code).toBe(0);
    expect(report).toMatch(/\| greeting \| harness \| 3 of 3 \|/);
    expect(report).toMatch(/\| greeting \| plain \| 0 of 3 \| 3 of 3 \|/);
  });

  test('a harness run that gives up is a fail, even if the hidden tests would pass', async () => {
    const { file, home } = makeEval({ full: 'false' });
    const { code, report, requests } = await evaluate({ file, home });
    expect(code).toBe(0);
    expect(requests.filter(({ step }) => step === 'implement')).toHaveLength(9);
    expect(report).toMatch(/\| greeting \| harness \| 0 of 3 \|/);
    expect(report).toContain('checks still fail after 3 attempts');
  });

  test('a plain call that reaches a limit is a fail too', async () => {
    const { file, home } = makeEval();
    const plain: Fake = (request) => ({ ...writes('done.txt')(request), outcome: 'turn_limit' });
    const { code, report } = await evaluate({ file, home, plain });
    expect(code).toBe(0);
    expect(report).toMatch(/\| greeting \| plain \| 0 of 3 \|/);
  });
});
