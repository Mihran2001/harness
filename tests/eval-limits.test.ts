import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, test } from 'vitest';
import { evalFolder, evaluate, makeEval, plainCalls, writes, type Fake } from './fake-eval.ts';

describe('money', () => {
  test('shows the number of runs and the highest cost, and starts nothing without a yes', async () => {
    const { file, home } = makeEval({ limit: 2, total: 5 });
    const { code, questions, requests } = await evaluate({ file, home, confirm: false });
    expect(code).toBe(3);
    expect(requests).toEqual([]);
    expect(questions).toHaveLength(1);
    expect(questions[0]).toContain('6 agent runs');
    expect(questions[0]).toContain('$12.00');
    expect(questions[0]).toContain('$5.00');
  });

  test('starts a run only if its whole limit still fits', async () => {
    // Costs 0.30, 0.20, 0.30: after three runs, 1.80 minus 0.80 leaves exactly one more.
    const { file, home } = makeEval({ total: 1.8 });
    const { code, requests, text, report } = await evaluate({ file, home });
    expect(code).toBe(3);
    expect(plainCalls(requests)).toHaveLength(2);
    expect(requests).toHaveLength(6);
    expect(text).toContain('money limit');
    expect(report).toContain('4 of 6 runs');
  });

  test('continues where it stopped once the limit is raised', async () => {
    const { file, home, content, save } = makeEval({ total: 1.8 });
    await evaluate({ file, home });
    content.maxBudgetUsd = 50;
    save();
    const { code, requests, questions, report } = await evaluate({ file, home, resume: true });
    expect(code).toBe(0);
    expect(requests.map(({ step }) => step)).toEqual(['plan', 'implement', 'plain']);
    expect(questions[0]).toContain('2 agent runs');
    expect(report).toContain('6 of 6 runs');
  });

  test('counts a run with an unknown cost as its full limit', async () => {
    const { file, home } = makeEval({ total: 2.5 });
    const plain: Fake = (request) => ({ ...writes('done.txt')(request), costUsd: null });
    const { code, report } = await evaluate({ file, home, plain });
    expect(code).toBe(1);
    expect(report).toContain('at most $1.30');
  });

  test('counts a run that crashed as its full limit', async () => {
    const { file, home, folder } = await crashed();
    const { questions, report } = await evaluate({ file, home, resume: true });
    expect(evalFolder(home)).toBe(folder);
    expect(questions[0]).toContain('$1.50 already spent');
    expect(report).toContain('6 of 6 runs');
  });

  /** An eval whose process died after two finished runs, in the middle of the third. */
  async function crashed() {
    const { file, home } = makeEval();
    const { folder } = await evaluate({ file, home });
    const journal = path.join(folder, 'runs.jsonl');
    const lines = readFileSync(journal, 'utf8').trim().split('\n');
    writeFileSync(journal, `${lines.slice(0, 5).join('\n')}\n`);
    return { file, home, folder };
  }
});

describe('problems that are not the solution’s fault', () => {
  const failing: Fake = () => ({ outcome: 'error', message: 'usage limit reached', costUsd: null });

  test('stop the eval, and the run is repeated later', async () => {
    const { file, home } = makeEval();
    const first = await evaluate({ file, home, plain: failing });
    expect(first.code).toBe(1);
    expect(first.requests).toHaveLength(3);
    expect(first.text).toContain('usage limit reached');
    expect(first.text).toContain('--continue');

    const second = await evaluate({ file, home, resume: true });
    expect(second.code).toBe(0);
    expect(second.requests[0]?.step).toBe('plain');
    expect(second.report).toMatch(/\| greeting \| plain \| 3 of 3 \|/);
    expect(second.report).toContain('1 interrupted');
  });

  test('also stop it when the harness meets them', async () => {
    const { file, home } = makeEval();
    const { code, report } = await evaluate({ file, home, implement: failing });
    expect(code).toBe(1);
    expect(report).toContain('0 of 6 runs');
  });

  test('include a setup that fails', async () => {
    const { file, home } = makeEval({ setup: 'echo no network; false' });
    const { code, requests, text } = await evaluate({ file, home });
    expect(code).toBe(1);
    expect(requests).toEqual([]);
    expect(text).toContain('setup failed');
  });

  test('Ctrl+C stops the eval and keeps the finished runs', async () => {
    const { file, home } = makeEval();
    const stop = new AbortController();
    const plain: Fake = () => {
      stop.abort();
      return { outcome: 'stopped', costUsd: null };
    };
    const { code, report } = await evaluate({ file, home, plain, signal: stop.signal });
    expect(code).toBe(3);
    expect(report).toContain('1 of 6 runs');
  });
});

describe('--continue', () => {
  test('needs an earlier eval of the same tasks', async () => {
    const { file, home, content, save } = makeEval({ total: 1.8 });
    await expect(evaluate({ file, home, resume: true })).rejects.toThrow('no unfinished eval');
    await evaluate({ file, home });
    if (content.tasks[0]) content.tasks[0].request = 'Something else';
    save();
    await expect(evaluate({ file, home, resume: true })).rejects.toThrow('no unfinished eval');
  });

  test('refuses an eval that is finished', async () => {
    const { file, home } = makeEval();
    await evaluate({ file, home });
    await expect(evaluate({ file, home, resume: true })).rejects.toThrow('no unfinished eval');
  });
});
