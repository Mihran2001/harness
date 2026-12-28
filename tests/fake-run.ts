import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect } from 'vitest';
import type { AgentRequest, AgentResult } from '../src/agent.ts';
import type { ExitCode } from '../src/exit.ts';
import type { Decision } from '../src/steps/approve.ts';
import { resumeTask, runTask, type RunOptions } from '../src/workflow.ts';
import { git, makeProject, makeRepo, plan, validConfig } from './helpers.ts';

export type FakeStep = (request: AgentRequest) => Partial<AgentResult>;

export const planned: FakeStep = () => ({ output: plan });
export const writes =
  (name: string, text = 'x'): FakeStep =>
  ({ folder }) => {
    writeFileSync(path.join(folder, name), text);
    return {};
  };

// The check passes only when the agent has created done.txt.
export const config = {
  ...validConfig,
  setup: 'echo setup-ran',
  verify: { quick: 'true', full: 'echo checking; test -f done.txt' },
};

interface Setup {
  steps: FakeStep[];
  decisions?: Decision[];
  /** Answers to yes/no questions, in order. */
  answers?: boolean[];
  repo?: string;
  home?: string;
  /** Continues this run instead of starting a new one. */
  resume?: string;
  signal?: AbortSignal;
  quick?: boolean;
  pr?: boolean;
  unattended?: boolean;
}

/** Runs a task with a scripted agent. Each agent call costs $1 unless the step says otherwise. */
export async function run({
  steps,
  decisions = [{ kind: 'approve' }],
  answers = [],
  repo = makeRepo(config),
  home = makeProject(),
  resume,
  signal = new AbortController().signal,
  quick = false,
  pr = false,
  unattended = false,
}: Setup) {
  const requests: AgentRequest[] = [];
  const messages: string[] = [];
  const questions: string[] = [];
  let output = '';
  const options: Omit<RunOptions, 'task' | 'home' | 'quick' | 'pr' | 'unattended'> = {
    folder: repo,
    signal,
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
      confirm: (question) => {
        questions.push(question);
        const answer = answers.shift();
        if (answer === undefined) throw new Error(`unexpected question: ${question}`);
        return Promise.resolve(answer);
      },
    },
  };
  const runs = path.join(repo, '.harness', 'runs');
  const findRuns = () => (existsSync(runs) ? readdirSync(runs) : []);
  const before = findRuns();
  const code: ExitCode = resume
    ? await resumeTask({ ...options, runId: resume })
    : await runTask({ ...options, task: 'Say hello', home, quick, pr, unattended });

  const id = resume ?? findRuns().find((name) => !before.includes(name)) ?? '';
  const read = (name: string) => readFileSync(path.join(runs, id, name), 'utf8');
  const logs = (id ? readdirSync(path.join(runs, id)) : []).filter((name) => name.endsWith('.log'));
  return {
    code,
    repo,
    home,
    requests,
    questions,
    /** What the user saw of the project's own commands. */
    output,
    /** The full output of the project's own commands, as saved with the run. */
    saved: logs.map(read).join(''),
    text: messages.join('\n'),
    id,
    branch: `harness/${id}`,
    worktree: path.join(home, 'worktrees', path.basename(repo), id),
    state: id ? (JSON.parse(read('state.json')) as Record<string, unknown>) : {},
    events: id
      ? read('events.jsonl')
          .trim()
          .split('\n')
          .map((line) => JSON.parse(line) as Record<string, unknown>)
      : [],
  };
}

export function expectNoCommit({ repo, branch }: { repo: string; branch: string }) {
  expect(git(repo, 'rev-parse', branch)).toBe(git(repo, 'rev-parse', 'main'));
}
