import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { startAwakeTimer } from '../src/eval/timer.ts';
import { evaluate, makeEval, type Fake } from './fake-eval.ts';

const serious = { severity: 'serious', file: 'done.txt', line: 1, reason: 'It is wrong' };
const minor = { severity: 'minor', file: 'done.txt', line: null, reason: 'It is short' };
const harnessOnly = { extra: { sides: ['harness'] }, config: { review: true } };

/** Writes the first text, and the second one after a review. */
const improve =
  (before: string, after: string): Fake =>
  ({ folder, prompt }) => {
    writeFileSync(path.join(folder, 'done.txt'), prompt.includes('<review>') ? after : before);
    return {};
  };

describe('before and after the review', () => {
  test('shows what the review fixed', async () => {
    const { file, home } = makeEval({ ...harnessOnly, hidden: 'grep -q good done.txt' });
    const result = await evaluate({
      file,
      home,
      implement: improve('bad', 'good'),
      findings: [serious, minor],
    });
    expect(result.code).toBe(0);
    expect(result.report).toMatch(/\| greeting \| harness \| 3 of 3 \| 3 of 3 \| \d+s \| \$0\.60 \|/);
    // The review and the fix cost $0.30 of the $0.60.
    expect(result.report).toContain('| greeting | 0 of 3 | 3 of 3 | 3 | 0 | 1.0 | 1.0 | $0.30 |');
  });

  test('shows what the review broke', async () => {
    const { file, home } = makeEval({ ...harnessOnly, hidden: 'grep -q good done.txt' });
    const { report } = await evaluate({
      file,
      home,
      implement: improve('good', 'bad'),
      findings: [serious],
    });
    expect(report).toContain('| greeting | 3 of 3 | 0 of 3 | 0 | 3 | 1.0 | 0.0 | $0.30 |');
  });

  test('tests the earlier version in a clean copy and saves its output', async () => {
    const { file, home } = makeEval({
      ...harnessOnly,
      hidden: 'echo proving; test -f done.txt',
    });
    const { folder, report } = await evaluate({ file, home });
    expect(report).toContain('| greeting | 3 of 3 | 3 of 3 | 0 | 0 | 0.0 | 0.0 | $0.10 |');
    const log = path.join(folder, 'runs/greeting-harness-1/hidden-tests-before-review.log');
    expect(readFileSync(log, 'utf8')).toContain('proving');
  });

  test('is left out of evals without a review', async () => {
    const { file, home } = makeEval();
    const { report } = await evaluate({ file, home });
    expect(report).not.toContain('Before the review');
  });

  test('counts a run that never reached the review as failed both times', async () => {
    const { file, home } = makeEval({ ...harnessOnly, full: 'false' });
    const { report } = await evaluate({ file, home });
    expect(report).toContain('| greeting | 0 of 3 | 0 of 3 | 0 | 0 | – | – | $0.00 |');
  });
});

describe('sides and rounds', () => {
  test('runs only the chosen side', async () => {
    const { file, home } = makeEval({ extra: { sides: ['harness'] } });
    const { requests, questions, report } = await evaluate({ file, home });
    expect(questions[0]).toContain('3 agent runs');
    expect(requests.map(({ step }) => step)).toEqual([1, 2, 3].flatMap(() => ['plan', 'implement']));
    expect(report).toContain('3 of 3 runs');
    expect(report).not.toContain('| plain |');
    expect(report).not.toContain('plain agent call');
  });

  test('can stop after one round and go on later', async () => {
    const { file, home, content, save } = makeEval({ extra: { sides: ['harness'], rounds: 1 } });
    const first = await evaluate({ file, home });
    expect(first.code).toBe(0);
    expect(first.report).toContain('1 of 1 runs');

    content.rounds = 3;
    save();
    const second = await evaluate({ file, home, resume: true });
    expect(second.folder).toBe(first.folder);
    expect(second.questions[0]).toContain('2 agent runs');
    expect(second.questions[0]).toContain('$0.30 already spent');
    expect(second.report).toContain('3 of 3 runs');
  });

  test.each([{ sides: [] }, { sides: ['other'] }, { sides: ['plain', 'plain'] }, { rounds: 0 }])(
    'rejects %j',
    async (extra) => {
      const { file, home } = makeEval({ extra });
      await expect(evaluate({ file, home })).rejects.toThrow('is invalid');
    },
  );
});

describe('time', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  test('does not count the time that the computer sleeps', () => {
    vi.useFakeTimers();
    const stop = startAwakeTimer();
    vi.advanceTimersByTime(60_000);
    // During sleep the clock goes on, but no timer runs.
    vi.setSystemTime(Date.now() + 3_600_000);
    vi.advanceTimersByTime(30_000);
    const time = stop();
    expect(time).toBeGreaterThanOrEqual(90_000);
    expect(time).toBeLessThan(100_000);
    expect(vi.getTimerCount()).toBe(0);
  });
});
