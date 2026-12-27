import { PassThrough } from 'node:stream';
import { describe, expect, test } from 'vitest';
import { askYesNo } from '../src/ask.ts';
import { askApproval } from '../src/steps/approve.ts';
import { plan } from './helpers.ts';

async function answer(typed: string) {
  const input = new PassThrough();
  const output = new PassThrough();
  input.end(typed);
  const decision = await askApproval(plan, input, output, new AbortController().signal);
  return { decision, shown: String(output.read()) };
}

describe('askApproval', () => {
  test('shows every part of the plan', async () => {
    const { shown } = await answer('a\n');
    for (const part of ['Add a greeting', 'Write done.txt', 'done.txt exists', 'No risks', 'Which name?']) {
      expect(shown).toContain(part);
    }
  });

  test('approves', async () => {
    expect((await answer('a\n')).decision).toEqual({ kind: 'approve' });
  });

  test('returns feedback', async () => {
    const { decision } = await answer('f\nuse another name\n');
    expect(decision).toEqual({ kind: 'feedback', text: 'use another name' });
  });

  test('cancels', async () => {
    expect((await answer('c\n')).decision).toEqual({ kind: 'cancel' });
  });

  test('asks again after an unknown answer or blank feedback', async () => {
    expect((await answer('yes?\nf\n\na\n')).decision).toEqual({ kind: 'approve' });
  });

  test('never approves when the input ends', async () => {
    expect((await answer('')).decision).toEqual({ kind: 'cancel' });
    expect((await answer('f\n')).decision).toEqual({ kind: 'cancel' });
  });
});

describe('askYesNo', () => {
  test.each([
    ['y\n', true],
    ['YES\n', true],
    ['n\n', false],
    ['yikes\n', false],
    ['\n', false],
    ['', false],
  ])('%j means %s', async (typed, expected) => {
    const input = new PassThrough();
    input.end(typed);
    const { signal } = new AbortController();
    expect(await askYesNo('Sure?', input, new PassThrough(), signal)).toBe(expected);
  });

  test('stopping the run counts as no', async () => {
    const user = new AbortController();
    const answer = askYesNo('Sure?', new PassThrough(), new PassThrough(), user.signal);
    user.abort();
    expect(await answer).toBe(false);
  });
});
