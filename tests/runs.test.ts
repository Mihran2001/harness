import { existsSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, test } from 'vitest';
import { cleanRun, listRuns } from '../src/runs.ts';
import { planned, run, writes } from './fake-run.ts';
import { git, makeRepo } from './helpers.ts';

const noQuestions = () => Promise.reject(new Error('unexpected question'));

describe('harness list', () => {
  test('shows each run', async () => {
    const first = await run({ steps: [planned, writes('done.txt')] });
    const second = await run({ ...first, steps: [planned], decisions: [] });
    const text = listRuns(first.repo);
    expect(text).toMatch(new RegExp(`${first.id}.*succeeded.*Say hello`));
    expect(text).toMatch(new RegExp(`${second.id}.*stopped.*approve.*Say hello`));
  });

  test('says when there are no runs, and survives an unreadable one', async () => {
    expect(listRuns(makeRepo())).toContain('No runs');
    const { repo, id } = await run({ steps: [planned], decisions: [] });
    writeFileSync(path.join(repo, '.harness/runs', id, 'state.json'), '{}');
    expect(listRuns(repo)).toMatch(new RegExp(`${id}.*unreadable`));
  });
});

describe('harness clean', () => {
  test('removes the worktree and keeps a branch with a commit', async () => {
    const { repo, id, worktree, branch } = await run({ steps: [planned, writes('done.txt')] });
    expect(await cleanRun(repo, id, noQuestions)).toBe(true);
    expect(existsSync(worktree)).toBe(false);
    expect(git(repo, 'show', `${branch}:done.txt`)).toBe('x');
    expect(git(repo, 'worktree', 'list')).not.toContain(id);
    expect(existsSync(path.join(repo, '.harness/runs', id, 'events.jsonl'))).toBe(true);
  });

  test('removes a branch without commits', async () => {
    const { repo, id, branch } = await run({ steps: [planned], decisions: [] });
    await cleanRun(repo, id, noQuestions);
    expect(git(repo, 'branch', '--list', branch)).toBe('');
  });

  test('asks before deleting work that is not committed', async () => {
    const failed = await run({ steps: [planned, writes('a'), writes('b'), writes('c')] });
    const questions: string[] = [];
    const answer = (value: boolean) => (question: string) => {
      questions.push(question);
      return Promise.resolve(value);
    };
    expect(await cleanRun(failed.repo, failed.id, answer(false))).toBe(false);
    expect(existsSync(path.join(failed.worktree, 'a'))).toBe(true);
    expect(questions[0]).toContain('a');
    expect(await cleanRun(failed.repo, failed.id, answer(true))).toBe(true);
    expect(existsSync(failed.worktree)).toBe(false);
  });

  test('refuses unknown ids', async () => {
    await expect(cleanRun(makeRepo(), '../..', noQuestions)).rejects.toMatchObject({ exitCode: 2 });
  });
});
