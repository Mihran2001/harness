import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, test } from 'vitest';
import type { AgentRequest, AgentResult } from '../src/agent.ts';
import type { Decision } from '../src/steps/approve.ts';
import { runTask } from '../src/workflow.ts';
import { git, makeProject, makeRepo, plan, validConfig } from './helpers.ts';

type FakeStep = (request: AgentRequest) => Partial<AgentResult>;

const planned: FakeStep = () => ({ output: plan });
const writes =
  (name: string, text = 'x'): FakeStep =>
  ({ folder }) => {
    writeFileSync(path.join(folder, name), text);
    return {};
  };

// The check passes only when the agent has created done.txt.
const config = {
  ...validConfig,
  setup: 'echo setup-ran',
  verify: { quick: 'true', full: 'echo checking; test -f done.txt' },
};

interface Setup {
  steps: FakeStep[];
  decisions?: Decision[];
  repo?: string;
}

/** Runs a task with a scripted agent. Each agent call costs $1 unless the step says otherwise. */
async function run({ steps, decisions = [{ kind: 'approve' }], repo = makeRepo(config) }: Setup) {
  const home = makeProject();
  const requests: AgentRequest[] = [];
  const messages: string[] = [];
  let output = '';
  const code = await runTask({
    task: 'Say hello',
    folder: repo,
    home,
    agent: (request) => {
      requests.push(request);
      const step = steps[requests.length - 1];
      if (!step) throw new Error('unexpected agent call');
      return Promise.resolve({
        outcome: 'success',
        message: '',
        costUsd: 1,
        turns: 1,
        denied: [],
        ...step(request),
      });
    },
    ui: {
      report: (message) => messages.push(message),
      output: (text) => (output += text),
      approve: () => Promise.resolve(decisions.shift() ?? { kind: 'cancel' }),
    },
  });

  const runs = path.join(repo, '.harness', 'runs');
  const id = existsSync(runs) ? readdirSync(runs)[0] : undefined;
  const read = (name: string) => readFileSync(path.join(runs, id ?? '', name), 'utf8');
  return {
    code,
    repo,
    requests,
    output,
    text: messages.join('\n'),
    id,
    branch: `harness/${id ?? ''}`,
    worktree: path.join(home, 'worktrees', path.basename(repo), id ?? ''),
    state: id ? (JSON.parse(read('state.json')) as Record<string, unknown>) : {},
    events: id
      ? read('events.jsonl')
          .trim()
          .split('\n')
          .map((line) => JSON.parse(line) as Record<string, unknown>)
      : [],
  };
}

function expectNoCommit({ repo, branch }: { repo: string; branch: string }) {
  expect(git(repo, 'rev-parse', branch)).toBe(git(repo, 'rev-parse', 'main'));
}

describe('a successful run', () => {
  test('commits on its own branch at the first attempt', async () => {
    const result = await run({ steps: [planned, writes('done.txt')] });
    expect(result.code).toBe(0);
    expect(git(result.repo, 'log', '--format=%s', `main..${result.branch}`)).toBe('Add a greeting');
    expect(git(result.repo, 'show', `${result.branch}:done.txt`)).toBe('x');
    expect(git(result.repo, 'branch', '--show-current')).toBe('main');
    expect(git(result.repo, 'status', '--porcelain')).toBe('');
    expect(existsSync(path.join(result.repo, 'done.txt'))).toBe(false);
    expect(result.state).toMatchObject({ status: 'succeeded', costUsd: 2, attempts: 1 });
  });

  test('prints the branch, changed files, time and cost', async () => {
    const result = await run({ steps: [planned, writes('done.txt')] });
    expect(result.text).toContain(result.branch);
    expect(result.text).toContain('done.txt');
    expect(result.text).toMatch(/time: \d+s/);
    expect(result.text).toContain('$2.00');
  });

  test('runs setup and shows command output', async () => {
    const result = await run({ steps: [planned, writes('done.txt')] });
    expect(result.output).toContain('setup-ran');
    expect(result.output).toContain('checking');
  });

  test('sends the failed output back and then succeeds', async () => {
    const result = await run({ steps: [planned, writes('wrong.txt'), writes('done.txt')] });
    expect(result.code).toBe(0);
    expect(result.requests[1]?.prompt).not.toContain('checking');
    expect(result.requests[2]?.prompt).toContain('checking');
    expect(result.state).toMatchObject({ attempts: 2 });
  });

  test('gives each step only its own tools, limited to the worktree', async () => {
    const { requests, worktree } = await run({ steps: [planned, writes('done.txt')] });
    expect(requests[0]).toMatchObject({
      step: 'plan',
      folder: worktree,
      tools: ['Read', 'Glob', 'Grep'],
      allowedTools: ['Read(./**)'],
    });
    expect(requests[1]).toMatchObject({
      step: 'implement',
      folder: worktree,
      tools: ['Read', 'Glob', 'Grep', 'Edit', 'Write', 'Bash'],
      allowedTools: ['Read(./**)', 'Edit(./**)', 'Bash(npm run *)'],
    });
    for (const { maxTurns } of requests) expect(maxTurns).toBeGreaterThan(0);
  });

  test('gives each step only the money that is left', async () => {
    const { requests } = await run({ steps: [planned, writes('a'), writes('done.txt')] });
    expect(requests.map((request) => request.maxBudgetUsd)).toEqual([5, 4, 3]);
  });

  test('logs events', async () => {
    const { events } = await run({ steps: [planned, writes('done.txt')] });
    expect(events.map((event) => event['event'])).toEqual([
      'started',
      'setup',
      'agent',
      'approval',
      'agent',
      'check',
      'finished',
    ]);
    expect(events[2]).toMatchObject({ step: 'plan', outcome: 'success', costUsd: 1 });
  });
});

describe('plan approval', () => {
  test('makes a new plan from feedback', async () => {
    const result = await run({
      steps: [planned, planned, writes('done.txt')],
      decisions: [{ kind: 'feedback', text: 'use blue' }, { kind: 'approve' }],
    });
    expect(result.code).toBe(0);
    expect(result.requests[1]?.prompt).toContain('use blue');
    expect(result.requests[1]?.prompt).toContain('Add a greeting');
    expect(result.requests[2]?.step).toBe('implement');
  });

  test('cancel exits 3 without implementing', async () => {
    const result = await run({ steps: [planned], decisions: [{ kind: 'cancel' }] });
    expect(result.code).toBe(3);
    expect(result.state).toMatchObject({ status: 'stopped' });
    expectNoCommit(result);
  });

  test('rejects a plan with the wrong shape', async () => {
    const result = await run({ steps: [() => ({ output: { summary: 'only this' } })] });
    expect(result.code).toBe(1);
    expect(result.text).toContain('plan');
  });
});

describe('a run that stops', () => {
  test('commits nothing after 3 failed checks and keeps the worktree', async () => {
    const result = await run({ steps: [planned, writes('a'), writes('b'), writes('c')] });
    expect(result.code).toBe(1);
    expect(result.requests).toHaveLength(4);
    expectNoCommit(result);
    expect(existsSync(path.join(result.worktree, 'c'))).toBe(true);
    expect(result.text).toContain(result.worktree);
    expect(result.state).toMatchObject({ status: 'failed', attempts: 3 });
  });

  test.each([
    { name: 'the money limit', outcome: 'budget_limit', code: 3, text: 'money limit' },
    { name: 'the turn limit', outcome: 'turn_limit', code: 3, text: 'turn limit' },
    { name: 'an agent error', outcome: 'error', code: 1, text: 'it broke' },
  ] as const)('stops at $name', async ({ outcome, code, text }) => {
    const result = await run({ steps: [planned, () => ({ outcome, message: 'it broke' })] });
    expect(result.code).toBe(code);
    expect(result.text).toContain(text);
    expect(result.text).toContain(result.worktree);
    expectNoCommit(result);
  });

  test('stops before the next step when no money is left', async () => {
    const result = await run({ steps: [() => ({ output: plan, costUsd: 5 })] });
    expect(result.code).toBe(3);
    expect(result.requests).toHaveLength(1);
    expect(result.text).toContain('money limit');
  });

  test('stops when a cost is unknown, even after success', async () => {
    const result = await run({ steps: [() => ({ output: plan, costUsd: null })] });
    expect(result.code).toBe(1);
    expect(result.requests).toHaveLength(1);
    expect(result.text).toContain('cost');
    expect(result.state).toMatchObject({ costUsd: null });
  });

  test('handles an agent that throws', async () => {
    const result = await run({
      steps: [
        () => {
          throw new Error('kaboom');
        },
      ],
    });
    expect(result.code).toBe(1);
    expect(result.text.match(/kaboom/g)).toHaveLength(1);
    expect(result.state).toMatchObject({ status: 'failed', costUsd: null });
  });

  test('fails when the agent changed nothing', async () => {
    const repo = makeRepo({ ...config, verify: { quick: 'true', full: 'true' } });
    const result = await run({ repo, steps: [planned, () => ({})] });
    expect(result.code).toBe(1);
    expect(result.text).toContain('changed nothing');
  });

  test('refuses commits made by the agent', async () => {
    const result = await run({
      steps: [
        planned,
        (request) => {
          writes('done.txt')(request);
          git(request.folder, 'add', '-A');
          git(request.folder, 'commit', '-q', '-m', 'sneaky');
          return {};
        },
      ],
    });
    expect(result.code).toBe(1);
    expect(result.text).toContain('commit');
  });

  test('stops when a git hook refuses the commit', async () => {
    const repo = makeRepo(config);
    writeFileSync(path.join(repo, '.git/hooks/pre-commit'), '#!/bin/sh\necho hook-says-no >&2\nexit 1\n', {
      mode: 0o755,
    });
    const result = await run({ repo, steps: [planned, writes('done.txt')] });
    expect(result.code).toBe(1);
    expect(result.text).toContain('hook-says-no');
    expectNoCommit(result);
  });
});

describe('preparation', () => {
  test('refuses a folder that is not a git repository', async () => {
    await expect(run({ repo: makeProject(config), steps: [] })).rejects.toMatchObject({ exitCode: 2 });
  });

  test('refuses a subfolder of the repository', async () => {
    const repo = makeRepo(config);
    mkdirSync(path.join(repo, 'packages'));
    await expect(run({ repo: path.join(repo, 'packages'), steps: [] })).rejects.toMatchObject({
      exitCode: 2,
    });
  });

  test('requires harness.json to be committed', async () => {
    const repo = makeRepo(config);
    git(repo, 'rm', '-q', '--cached', 'harness.json');
    git(repo, 'commit', '-q', '-m', 'remove');
    await expect(run({ repo, steps: [] })).rejects.toThrow('harness.json is not committed');
  });

  test('uses the committed config and warns about uncommitted changes', async () => {
    const repo = makeRepo(config);
    writeFileSync(path.join(repo, 'harness.json'), 'broken');
    const result = await run({ repo, steps: [planned, writes('done.txt')] });
    expect(result.code).toBe(0);
    expect(result.text).toContain('uncommitted changes');
  });

  test('ignores changes the agent makes to harness.json', async () => {
    const easy = JSON.stringify({ ...config, verify: { quick: 'true', full: 'true' } });
    const cheat = writes('harness.json', easy);
    const result = await run({ steps: [planned, cheat, cheat, cheat] });
    expect(result.code).toBe(1);
    expectNoCommit(result);
  });

  test('stops when setup fails, before any agent call', async () => {
    const repo = makeRepo({ ...config, setup: 'echo no-network; exit 4' });
    const result = await run({ repo, steps: [] });
    expect(result.code).toBe(1);
    expect(result.text).toContain('setup failed with exit code 4');
    expect(result.text).toContain(result.worktree);
  });

  test('stops when setup leaves files that git does not ignore', async () => {
    const repo = makeRepo({ ...config, setup: 'touch leftover.txt' });
    const result = await run({ repo, steps: [] });
    expect(result.code).toBe(1);
    expect(result.text).toContain('leftover.txt');
  });

  test('keeps .harness out of git without touching .gitignore', async () => {
    const repo = makeRepo(config);
    await run({ repo, steps: [planned], decisions: [] });
    await run({ repo, steps: [planned], decisions: [] });
    const exclude = readFileSync(path.join(repo, '.git/info/exclude'), 'utf8');
    expect(exclude.match(/^\.harness\/$/gm)).toHaveLength(1);
    expect(existsSync(path.join(repo, '.gitignore'))).toBe(false);
    expect(git(repo, 'status', '--porcelain')).toBe('');
  });
});
