import { spawn } from 'node:child_process';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, test } from 'vitest';
import { config, expectNoCommit, planned, run, writes } from './fake-run.ts';
import { git, makeRepo } from './helpers.ts';

function editState(repo: string, id: string, change: object) {
  const file = path.join(repo, '.harness/runs', id, 'state.json');
  const state = JSON.parse(readFileSync(file, 'utf8')) as object;
  writeFileSync(file, JSON.stringify({ ...state, ...change }));
}

describe('harness resume', () => {
  test('asks again about a cancelled plan without paying for a new one', async () => {
    const first = await run({ steps: [planned], decisions: [{ kind: 'cancel' }] });
    expect(first.code).toBe(3);
    expect(first.text).toContain(`harness resume ${first.id}`);

    const second = await run({ ...first, resume: first.id, steps: [writes('done.txt')] });
    expect(second.code).toBe(0);
    expect(second.requests.map((request) => request.step)).toEqual(['implement']);
    expect(second.requests[0]?.maxBudgetUsd).toBe(4);
    expect(second.saved.match(/setup-ran/g)).toHaveLength(1);
    expect(second.state).toMatchObject({ status: 'succeeded', costUsd: 2 });
    expect(git(first.repo, 'show', `${first.branch}:done.txt`)).toBe('x');
  });

  test('repeats only an interrupted check', async () => {
    const user = new AbortController();
    const repo = makeRepo({
      ...config,
      verify: { quick: 'true', full: 'echo checking; test -f go || sleep 30' },
    });
    const running = run({ repo, steps: [planned, writes('done.txt')], signal: user.signal });
    await waitFor(() => readEvents(repo).includes('"step":"implement"'));
    setTimeout(() => {
      user.abort();
    }, 200);
    const first = await running;
    expect(first.code).toBe(3);
    expect(first.state).toMatchObject({ status: 'stopped', step: 'check', attempts: 1 });
    expectNoCommit(first);

    writeFileSync(path.join(first.worktree, 'go'), '');
    const second = await run({ ...first, resume: first.id, steps: [] });
    expect(second.code).toBe(0);
    expect(second.requests).toEqual([]);
  });

  test('continues an interrupted implement step as the same attempt', async () => {
    const user = new AbortController();
    const first = await run({
      signal: user.signal,
      steps: [
        planned,
        () => {
          user.abort();
          return { outcome: 'stopped', costUsd: 0.5 };
        },
      ],
    });
    expect(first.code).toBe(3);

    const second = await run({ ...first, resume: first.id, steps: [writes('done.txt')] });
    expect(second.code).toBe(0);
    expect(second.questions).toEqual([]);
    expect(second.requests[0]?.maxBudgetUsd).toBe(3.5);
    expect(second.state).toMatchObject({ attempts: 1 });
  });

  test('keeps the output of a failed check for the next attempt', async () => {
    const first = await run({
      steps: [planned, writes('wrong.txt'), () => ({ outcome: 'turn_limit' })],
    });
    expect(first.code).toBe(3);
    const second = await run({ ...first, resume: first.id, steps: [writes('done.txt')] });
    expect(second.requests[0]?.prompt).toContain('checking');
    expect(second.state).toMatchObject({ attempts: 2, status: 'succeeded' });
  });

  test('keeps feedback when the new plan was interrupted', async () => {
    const first = await run({
      steps: [planned, () => ({ outcome: 'error', message: 'offline' })],
      decisions: [{ kind: 'feedback', text: 'use blue' }],
    });
    const second = await run({ ...first, resume: first.id, steps: [planned], decisions: [] });
    expect(second.requests[0]?.prompt).toContain('use blue');
  });

  describe('with an unknown cost', () => {
    const stopped = () =>
      run({ steps: [planned, () => ({ outcome: 'stopped', costUsd: null })] });

    test('asks, then continues with the money left from known costs', async () => {
      const first = await stopped();
      expect(first.text).toContain('unknown');
      const second = await run({
        ...first,
        resume: first.id,
        steps: [writes('done.txt')],
        answers: [true],
      });
      expect(second.questions[0]).toContain('$4.00');
      expect(second.code).toBe(0);
      expect(second.requests[0]?.maxBudgetUsd).toBe(4);
      expect(second.text).toContain('at least $2.00');
    });

    test('stops when refused and asks again next time', async () => {
      const first = await stopped();
      const second = await run({ ...first, resume: first.id, steps: [], answers: [false] });
      expect(second.code).toBe(3);
      const third = await run({ ...first, resume: first.id, steps: [], answers: [false] });
      expect(third.questions).toHaveLength(1);
    });

    test('treats a crash during an agent step as an unknown cost', async () => {
      let saved: unknown;
      const repo = makeRepo(config);
      await run({
        repo,
        steps: [
          (request) => {
            const id = path.basename(request.folder);
            saved = JSON.parse(readFileSync(path.join(repo, '.harness/runs', id, 'state.json'), 'utf8'));
            return { outcome: 'error' };
          },
        ],
      });
      expect(saved).toMatchObject({ status: 'running', unknownCosts: 1 });
    });
  });

  describe('refuses', () => {
    test('a run that succeeded', async () => {
      const first = await run({ steps: [planned, writes('done.txt')] });
      await expect(run({ ...first, resume: first.id, steps: [] })).rejects.toThrow('succeeded');
    });

    test('a run without attempts left', async () => {
      const first = await run({ steps: [planned, writes('a'), writes('b'), writes('c')] });
      expect(first.text).not.toContain('harness resume');
      await expect(run({ ...first, resume: first.id, steps: [] })).rejects.toThrow('attempts');
    });

    test('a run without money left', async () => {
      const first = await run({ steps: [() => ({ ...planned({} as never), costUsd: 5 })] });
      const second = await run({ ...first, resume: first.id, steps: [] });
      expect(second.code).toBe(3);
      expect(second.text).toContain('money limit');
    });

    test('a run that is still going, but not one whose process is gone', async () => {
      const first = await run({ steps: [planned], decisions: [] });
      const other = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 20000)', 'harness']);
      try {
        editState(first.repo, first.id, { status: 'running', pid: other.pid });
        await expect(run({ ...first, resume: first.id, steps: [] })).rejects.toThrow('running');
      } finally {
        other.kill();
      }
      await waitFor(() => other.exitCode !== null || other.signalCode !== null);
      const second = await run({ ...first, resume: first.id, steps: [writes('done.txt')] });
      expect(second.code).toBe(0);
    });

    test('a run whose worktree is gone', async () => {
      const first = await run({ steps: [planned], decisions: [] });
      rmSync(first.worktree, { recursive: true });
      await expect(run({ ...first, resume: first.id, steps: [] })).rejects.toThrow('worktree');
    });

    test.each(['../../etc', 'nope', '20260101-000000-abcd'])('the unknown id %s', async (id) => {
      await expect(run({ resume: id, steps: [] })).rejects.toMatchObject({ exitCode: 2 });
    });
  });
});

describe('harness run --quick', () => {
  test('skips the approval but not the checks or protection', async () => {
    const ok = await run({ quick: true, decisions: [], steps: [planned, writes('done.txt')] });
    expect(ok.code).toBe(0);
    expect(ok.saved).toContain('checking');
    expect(ok.text).toContain('Add a greeting');

    const bad = await run({ quick: true, decisions: [], steps: [planned, writes('.env.x')] });
    expect(bad.code).toBe(1);
    expectNoCommit(bad);
  });
});

function readEvents(repo: string): string {
  try {
    const id = git(repo, 'branch', '--list', 'harness/*', '--format=%(refname:lstrip=3)');
    return readFileSync(path.join(repo, '.harness/runs', id, 'events.jsonl'), 'utf8');
  } catch {
    return '';
  }
}

async function waitFor(condition: () => boolean): Promise<void> {
  const end = Date.now() + 5000;
  while (!condition()) {
    if (Date.now() > end) throw new Error('waited too long');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}
