import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { AgentRequest, AgentResult } from '../src/agent.ts';
import { runEval } from '../src/eval/run.ts';
import { git, makeProject, makeRepo, plan } from './helpers.ts';

export const HIDDEN = 'tests/hidden.sh';

export interface Options {
  /** The hidden test as it is in the real fix. */
  hidden?: string;
  full?: string;
  setup?: string;
  total?: number;
  limit?: number;
  /** More fields for the eval file and for the task's config. */
  extra?: { sides?: string[]; rounds?: number };
  config?: { review?: boolean; scripts?: string[] };
}

/** A project whose second commit is the real fix, and an eval file with one task for it. */
export function makeEval({
  hidden = 'test -f done.txt',
  full = 'test ! -f broken.txt',
  setup = 'true',
  total = 100,
  limit = 1,
  extra = {},
  config = {},
}: Options = {}) {
  const repo = makeRepo({ old: 'config' });
  const start = git(repo, 'rev-parse', 'HEAD');
  mkdirSync(path.join(repo, 'tests'));
  writeFileSync(path.join(repo, HIDDEN), `${hidden}\n`);
  writeFileSync(path.join(repo, 'done.txt'), 'the real fix');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'the real fix');
  const home = makeProject();
  const file = path.join(home, 'tasks.json');
  const content = {
    maxBudgetUsd: total,
    ...extra,
    tasks: [
      {
        name: 'greeting',
        repository: repo,
        start,
        request: 'Please say hello',
        solution: git(repo, 'rev-parse', 'HEAD'),
        tests: [HIDDEN],
        prove: `sh ${HIDDEN}`,
        config: { setup, verify: { quick: 'true', full }, protected: ['.env*'], maxBudgetUsd: limit, ...config },
      },
    ],
  };
  const save = () => {
    writeFileSync(file, JSON.stringify(content));
  };
  save();
  return { repo, home, file, content, save };
}

export type Fake = (request: AgentRequest) => Partial<AgentResult>;

export const writes =
  (name: string): Fake =>
  ({ folder }) => {
    writeFileSync(path.join(folder, name), 'x');
    return {};
  };

interface Setup {
  file: string;
  home: string;
  /** What the harness's implement step does. */
  implement?: Fake;
  plain?: Fake;
  /** What the review step answers. */
  findings?: object[];
  confirm?: boolean;
  resume?: boolean;
  signal?: AbortSignal;
}

/** Runs an eval with a fake agent. Plan and review cost $0.10, everything else $0.20. */
export async function evaluate({
  file,
  home,
  implement = writes('done.txt'),
  plain = writes('done.txt'),
  findings = [],
  confirm = true,
  resume = false,
  signal = new AbortController().signal,
}: Setup) {
  const requests: AgentRequest[] = [];
  const questions: string[] = [];
  const messages: string[] = [];
  const code = await runEval({
    file,
    home,
    resume,
    signal,
    agent: (request) => {
      requests.push(request);
      const base = { outcome: 'success' as const, message: '', turns: 1, denied: [] };
      if (request.step === 'plan') return Promise.resolve({ ...base, costUsd: 0.1, output: plan });
      if (request.step === 'review') {
        return Promise.resolve({ ...base, costUsd: 0.1, output: { findings } });
      }
      const step = request.step === 'plain' ? plain : implement;
      return Promise.resolve({ ...base, costUsd: 0.2, ...step(request) });
    },
    ui: {
      report: (message) => messages.push(message),
      confirm: (question) => {
        questions.push(question);
        return Promise.resolve(confirm);
      },
    },
  });
  const folder = evalFolder(home);
  return {
    code,
    requests,
    questions,
    text: messages.join('\n'),
    folder,
    report: folder ? readFileSync(path.join(folder, 'report.md'), 'utf8') : '',
  };
}

export function evalFolder(home: string): string {
  const evals = path.join(home, 'evals');
  const [id] = existsSync(evals) ? readdirSync(evals) : [];
  return id === undefined ? '' : path.join(evals, id);
}

export const plainCalls = (requests: AgentRequest[]) => requests.filter(({ step }) => step === 'plain');
