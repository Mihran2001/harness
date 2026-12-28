import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, test } from 'vitest';
import { config, expectNoCommit, planned, run, writes, type FakeStep } from './fake-run.ts';
import { git, makeRepo } from './helpers.ts';

const serious = { severity: 'serious', file: 'done.txt', line: 1, reason: 'The greeting is empty' };
const minor = { severity: 'minor', file: 'done.txt', line: null, reason: 'The name is unclear' };
const reviewed =
  (...findings: object[]): FakeStep =>
  () => ({ output: { findings } });

const makeReviewRepo = (change: object = {}) => makeRepo({ ...config, review: true, ...change });
const stepsOf = ({ requests }: { requests: { step: string }[] }) => requests.map(({ step }) => step);

describe('review', () => {
  test('is off by default', async () => {
    const result = await run({ steps: [planned, writes('done.txt')] });
    expect(result.code).toBe(0);
    expect(stepsOf(result)).toEqual(['plan', 'implement']);
  });

  test('commits when nothing is found', async () => {
    const result = await run({
      repo: makeReviewRepo(),
      steps: [planned, writes('done.txt'), reviewed()],
    });
    expect(result.code).toBe(0);
    expect(stepsOf(result)).toEqual(['plan', 'implement', 'review']);
    expect(result.text).toContain('the review found nothing');
    expect(git(result.repo, 'show', `${result.branch}:done.txt`)).toBe('x');
  });

  test('sees the task, plan, changes and check output, with tools that only read', async () => {
    const { requests } = await run({
      repo: makeReviewRepo(),
      steps: [planned, writes('done.txt', 'my new greeting'), reviewed()],
    });
    const [planning, , review] = requests;
    expect(review?.prompt).toContain('Say hello');
    expect(review?.prompt).toContain('Add a greeting');
    expect(review?.prompt).toContain('+my new greeting');
    expect(review?.prompt).toContain('checking');
    expect(review?.tools).toEqual(planning?.tools);
    expect(review?.allowedTools).toEqual(planning?.allowedTools);
    expect(review?.outputSchema).toBeDefined();
  });

  test('only shows minor findings', async () => {
    const result = await run({
      repo: makeReviewRepo(),
      steps: [planned, writes('done.txt'), reviewed(minor)],
    });
    expect(result.code).toBe(0);
    expect(stepsOf(result)).toEqual(['plan', 'implement', 'review']);
    expect(result.text).toContain('minor: done.txt: The name is unclear');
  });

  test('sends serious findings back once, then checks again', async () => {
    const result = await run({
      repo: makeReviewRepo(),
      steps: [planned, writes('done.txt'), reviewed(serious, minor), writes('done.txt', 'better')],
    });
    expect(result.code).toBe(0);
    expect(stepsOf(result)).toEqual(['plan', 'implement', 'review', 'implement']);
    expect(result.requests[1]?.prompt).not.toContain('review');
    expect(result.requests[3]?.prompt).toContain('done.txt:1: The greeting is empty');
    expect(result.requests[3]?.prompt).not.toContain('The name is unclear');
    expect(result.events.filter(({ event }) => event === 'check')).toHaveLength(2);
    expect(result.events.find(({ event }) => event === 'review')).toMatchObject({
      findings: [serious, minor],
    });
    expect(git(result.repo, 'show', `${result.branch}:done.txt`)).toBe('better');
  });

  test('gives the fix one more attempt than usual and repeats the findings', async () => {
    const full = 'grep -q good done.txt';
    const bad = writes('done.txt', 'bad');
    const result = await run({
      repo: makeReviewRepo({ verify: { quick: 'true', full }, maxBudgetUsd: 20 }),
      steps: [planned, bad, bad, writes('done.txt', 'good'), reviewed(serious), bad],
    });
    expect(result.code).toBe(1);
    expect(result.text).toContain('attempt 4 of 4');
    expect(result.text).toContain('after 4 attempts');
    expectNoCommit(result);

    const early = await run({
      repo: makeReviewRepo({ verify: { quick: 'true', full }, maxBudgetUsd: 20 }),
      steps: [planned, writes('done.txt', 'good'), reviewed(serious), bad, writes('done.txt', 'good')],
    });
    expect(early.code).toBe(0);
    expect(early.requests[4]?.prompt).toContain('The greeting is empty');
    expect(early.requests[4]?.prompt).toContain('checks failed');
  });

  test('does not send an old check failure along with the findings', async () => {
    const result = await run({
      repo: makeReviewRepo({ maxBudgetUsd: 20 }),
      steps: [planned, writes('a'), writes('done.txt'), reviewed(serious), writes('b')],
    });
    expect(result.requests[2]?.prompt).toContain('checks failed');
    expect(result.requests[4]?.prompt).not.toContain('checks failed');
  });

  test('protects files during the fix too', async () => {
    const result = await run({
      repo: makeReviewRepo(),
      steps: [planned, writes('done.txt'), reviewed(serious), writes('.env')],
    });
    expect(result.code).toBe(1);
    expect(result.text).toContain('protected files were changed');
    expectNoCommit(result);
  });

  test('rejects an answer with the wrong shape', async () => {
    const result = await run({
      repo: makeReviewRepo(),
      steps: [planned, writes('done.txt'), reviewed({ severity: 'huge' })],
    });
    expect(result.code).toBe(1);
    expect(result.text).toContain('invalid review');
    expectNoCommit(result);
  });

  test('stops at the money limit without a commit', async () => {
    const result = await run({
      repo: makeReviewRepo({ maxBudgetUsd: 2 }),
      steps: [planned, writes('done.txt')],
    });
    expect(result.code).toBe(3);
    expect(result.text).toContain('money limit');
    expectNoCommit(result);
  });

  test('continues with the review after a stop, and never reviews twice', async () => {
    const failing: FakeStep = () => ({ outcome: 'error', message: 'offline' });
    const first = await run({
      repo: makeReviewRepo({ maxBudgetUsd: 20 }),
      steps: [planned, writes('done.txt'), failing],
    });
    expect(first.code).toBe(1);
    expect(first.state).toMatchObject({ step: 'review' });

    const second = await run({ ...first, resume: first.id, steps: [reviewed(serious), failing] });
    expect(second.requests[0]?.prompt).toContain('checking');
    expect(second.state).toMatchObject({ step: 'implement', review: [serious] });

    const third = await run({ ...first, resume: first.id, steps: [writes('b')] });
    expect(third.code).toBe(0);
    expect(stepsOf(third)).toEqual(['implement']);
    expect(third.requests[0]?.prompt).toContain('The greeting is empty');
  });

  test('saves the version that was reviewed', async () => {
    const result = await run({
      repo: makeReviewRepo(),
      steps: [planned, writes('done.txt', 'first'), reviewed(serious), writes('done.txt', 'second')],
    });
    const file = path.join(result.repo, '.harness/runs', result.id, 'reviewed.patch');
    expect(readFileSync(file, 'utf8')).toContain('+first');
    expect(readFileSync(file, 'utf8')).not.toContain('second');
  });

  test('cuts a very large diff and says so', async () => {
    const { requests } = await run({
      repo: makeReviewRepo(),
      steps: [planned, writes('done.txt', 'line\n'.repeat(60_000)), reviewed()],
    });
    expect(requests[2]?.prompt.length).toBeLessThan(150_000);
    expect(requests[2]?.prompt).toContain('The diff is too long to show in full');
  });
});
