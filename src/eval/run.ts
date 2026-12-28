import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Agent, AgentRequest, AgentResult } from '../agent.ts';
import { EXIT, messageOf, StopError, type ExitCode } from '../exit.ts';
import { applyPatch, createPatch, findHead } from '../git.ts';
import { refuseEdit } from '../guard.ts';
import { openOutputLog } from '../log.ts';
import { renderPrompt } from '../prompts.ts';
import { findRunIds, loadState, runFolder } from '../state.ts';
import { check } from '../steps/check.ts';
import { describeShell, IMPLEMENT_TURNS, implementAccess } from '../steps/implement.ts';
import { PLAN_ACCESS } from '../steps/plan.ts';
import { createRunId, setUp } from '../steps/prepare.ts';
import { findSerious, REVIEWED_PATCH, type Finding } from '../steps/review.ts';
import { MAX_ATTEMPTS, runTask, type Ui } from '../workflow.ts';
import { addHiddenTests, makeCopy, removeFolder } from './copy.ts';
import {
  addEntry,
  createJournal,
  findUnfinished,
  nextFolder,
  remainingRuns,
  sumSpending,
  type FinishedRun,
  type Journal,
  type RunKey,
  type Scope,
} from './journal.ts';
import { buildReport, formatSpending } from './report.ts';
import { loadTasks, type EvalTask } from './tasks.ts';
import { startAwakeTimer } from './timer.ts';

/** As many turns as all of the harness's steps have together. */
const PLAIN_TURNS = PLAN_ACCESS.maxTurns + MAX_ATTEMPTS * IMPLEMENT_TURNS;

export interface EvalOptions {
  file: string;
  /** The harness's own folder, normally ~/.harness. */
  home: string;
  /** Continues the newest unfinished eval of the same tasks. */
  resume: boolean;
  agent: Agent;
  ui: Pick<Ui, 'report' | 'confirm'>;
  signal: AbortSignal;
}

/** Runs every task several times with the harness, with one plain agent call, or with both. */
export async function runEval(options: EvalOptions): Promise<ExitCode> {
  const { file, home, resume, ui, signal } = options;
  const { maxBudgetUsd, ...scope } = loadTasks(file);
  const { tasks } = scope;
  const evals = path.join(home, 'evals');
  const earlier = resume ? findUnfinished(evals, scope) : undefined;
  if (resume && !earlier) {
    throw new StopError('There is no unfinished eval of exactly these tasks.', EXIT.usage);
  }
  if (!(await confirmCost(ui, scope, maxBudgetUsd, earlier))) {
    ui.report('nothing was started');
    return EXIT.stopped;
  }

  const journal = earlier ?? createJournal(path.join(evals, createRunId()), tasks);
  const report = path.join(journal.folder, 'report.md');
  const saveReport = () => {
    writeFileSync(report, buildReport(scope, journal.entries));
  };
  const end = (exitCode: ExitCode, message: string) => {
    ui.report(
      [
        message,
        ...(exitCode === EXIT.success ? [] : ['to continue: harness eval <file> --continue']),
        `cost: ${formatSpending(sumSpending(tasks, journal.entries))}`,
        `report: ${report}`,
      ].join('\n'),
    );
    return exitCode;
  };

  const isStopped = () => signal.aborted;

  saveReport();
  const runs = remainingRuns(scope, journal.entries);
  for (const [index, { task, side, round }] of runs.entries()) {
    if (isStopped()) return end(EXIT.stopped, 'eval stopped: you stopped it');
    const { costUsd } = sumSpending(tasks, journal.entries);
    // Rounded, because sums such as 0.1 + 0.2 are not exact.
    if (Number((costUsd + task.config.maxBudgetUsd).toFixed(6)) > maxBudgetUsd) {
      return end(
        EXIT.stopped,
        `eval stopped: the next run could go over the money limit of $${maxBudgetUsd.toFixed(2)}`,
      );
    }
    ui.report(`run ${String(index + 1)} of ${String(runs.length)}: ${task.name}, ${side}, round ${String(round)}`);
    const problem = await recordRun(options, journal, task, { side, round });
    saveReport();
    if (isStopped()) return end(EXIT.stopped, 'eval stopped: you stopped it');
    if (problem !== undefined) return end(EXIT.failed, `eval stopped: ${problem}`);
  }
  return end(EXIT.success, 'eval finished');
}

function confirmCost(
  ui: EvalOptions['ui'],
  scope: Scope,
  limit: number,
  earlier: Journal | undefined,
): Promise<boolean> {
  const entries = earlier?.entries ?? [];
  const runs = remainingRuns(scope, entries);
  const sum = runs.reduce((total, { task }) => total + task.config.maxBudgetUsd, 0);
  const spent = sumSpending(scope.tasks, entries).costUsd;
  return ui.confirm(
    `This starts up to ${String(runs.length)} agent runs. With their own limits they could cost ` +
      `$${sum.toFixed(2)} together. The whole eval stops at $${limit.toFixed(2)}` +
      `${earlier ? `, with $${spent.toFixed(2)} already spent` : ''}. ` +
      'A run can go slightly over its limit. Start?',
  );
}

/** Does one run and saves the result. Returns why the eval must stop, or undefined to go on. */
async function recordRun(
  { agent, home, ui, signal }: EvalOptions,
  journal: Journal,
  task: EvalTask,
  { side, round }: Pick<RunKey, 'side' | 'round'>,
): Promise<string | undefined> {
  const folder = nextFolder(journal, { task: task.name, side, round });
  const key: RunKey = { task: task.name, side, round, folder };
  addEntry(journal, { event: 'started', ...key });
  const logs = path.join(journal.folder, folder);
  mkdirSync(logs, { recursive: true });
  const work = path.join(home, 'evals', 'work', path.basename(journal.folder));
  const calls: Call[] = [];
  const context: Context = { task, logs, work, agent: track(agent, calls), signal };

  try {
    removeFolder(work);
    makeCopy(task, task.start, path.join(work, 'project'));
    const stopTimer = startAwakeTimer();
    let done: Work;
    let durationMs: number;
    try {
      done = await (side === 'harness' ? workWithHarness : workPlain)(context);
    } finally {
      durationMs = stopTimer();
    }
    const { result, problem } = done;
    requireRealResult(calls, problem);

    const proof = await prove(context, result);
    const passed = problem === '' && proof.passed;
    const { checksPassed } = proof;
    const reason = passed ? '' : problem || 'the hidden tests fail';
    const { costUsd } = sumCosts(calls, task);
    const review = await judgeReview(context, calls);
    addEntry(journal, {
      ...{ event: 'finished', ...key, passed, checksPassed, durationMs, costUsd, reason },
      ...(review && { review }),
    });
    ui.report(`  ${passed ? 'passed' : `failed: ${reason}`}`);
    return undefined;
  } catch (error) {
    const reason = messageOf(error);
    addEntry(journal, { event: 'interrupted', ...key, ...sumCosts(calls, task), reason });
    return reason;
  } finally {
    removeFolder(work);
  }
}

/** An agent call and the step that made it. */
type Call = AgentResult & Pick<AgentRequest, 'step'>;

interface Context {
  task: EvalTask;
  /** Folder for this run's logs. */
  logs: string;
  /** Folder for the working copy. Deleted after the run. */
  work: string;
  agent: Agent;
  signal: AbortSignal;
}

interface Work {
  /** The folder with the agent's changes. */
  result: string;
  /** Why the work did not finish, or an empty string. */
  problem: string;
}

async function workWithHarness({ task, logs, work, agent, signal }: Context): Promise<Work> {
  const folder = path.join(work, 'project');
  const log = openOutputLog(logs, 'agent');
  const report = (message: string) => {
    log.write(`${message}\n`);
  };
  const exitCode = await runTask({
    task: task.request,
    config: task.config,
    home: path.join(work, 'home'),
    folder,
    quick: true,
    pr: false,
    agent,
    signal,
    ui: {
      report,
      output: log.write,
      approve: () => Promise.resolve({ kind: 'approve' }),
      // Nobody is here to look at changed scripts, so they are not accepted.
      confirm: () => Promise.resolve(false),
    },
  });
  const [runId = ''] = findRunIds(folder);
  const saved = path.join(logs, 'harness');
  cpSync(runFolder(folder, runId), saved, { recursive: true });
  const result = loadState(folder, runId).worktree;
  return { result, problem: exitCode === EXIT.success ? '' : readProblem(saved) };
}

/** Reads from the event log why a harness run did not succeed. */
function readProblem(folder: string): string {
  const last = readFileSync(path.join(folder, 'events.jsonl'), 'utf8').trim().split('\n').at(-1);
  const { problem } = JSON.parse(last ?? '{}') as { problem?: string };
  return problem ?? 'the harness did not succeed';
}

async function workPlain({ task, logs, work, agent, signal }: Context): Promise<Work> {
  const folder = path.join(work, 'project');
  const { setup, protected: protectedFiles, scripts, maxBudgetUsd } = task.config;
  await setUp(setup, folder, openOutputLog(logs, 'setup').write, signal);
  const log = openOutputLog(logs, 'agent');
  const { outcome, message } = await agent({
    ...implementAccess(scripts),
    step: 'plain',
    prompt: renderPrompt('plain.md', {
      task: task.request,
      shell: describeShell(scripts),
      protected: protectedFiles.join('\n'),
    }),
    folder,
    maxTurns: PLAIN_TURNS,
    maxBudgetUsd,
    onActivity: (text) => {
      log.write(`${text}\n`);
    },
    refuseEdit: (file) => refuseEdit(file, folder, protectedFiles),
    signal,
  });
  log.write(`${outcome}: ${message}\n`);
  return { result: folder, problem: outcome === 'success' ? '' : `${outcome}: ${message}` };
}

/** Saves the agent's changes, then adds the hidden tests and runs them and all checks. */
async function prove({ task, logs, work, signal }: Context, folder: string) {
  // The harness works in a worktree of the copy, so both sides start from the copy's commit.
  const base = findHead(path.join(work, 'project')) ?? 'HEAD';
  writeFileSync(path.join(logs, 'changes.patch'), createPatch(folder, base));
  addHiddenTests(task, folder);
  const tests = await check(task.prove, folder, openOutputLog(logs, 'hidden-tests').write, signal);
  const all = await check(
    task.config.verify.full,
    folder,
    openOutputLog(logs, 'checks').write,
    signal,
  );
  return { passed: tests.passed, checksPassed: all.passed };
}

/** Tests the version before the review in a clean copy. Undefined if there was no review. */
async function judgeReview(
  { task, logs, work, signal }: Context,
  calls: Call[],
): Promise<FinishedRun['review']> {
  const patch = path.join(logs, 'harness', REVIEWED_PATCH);
  if (!existsSync(patch)) return undefined;
  const folder = path.join(work, 'before-review');
  makeCopy(task, task.start, folder);
  await setUp(task.config.setup, folder, openOutputLog(logs, 'setup-before-review').write, signal);
  applyPatch(folder, readFileSync(patch, 'utf8'));
  addHiddenTests(task, folder);
  const { write } = openOutputLog(logs, 'hidden-tests-before-review');
  const { passed } = await check(task.prove, folder, write, signal);

  const state = JSON.parse(readFileSync(path.join(logs, 'harness', 'state.json'), 'utf8')) as {
    review: Finding[] | null;
  };
  const serious = findSerious(state.review).length;
  const first = calls.findIndex(({ step }) => step === 'review');
  return {
    passedBefore: passed,
    serious,
    minor: (state.review?.length ?? 0) - serious,
    costUsd: sumCosts(calls.slice(first), task).costUsd,
  };
}

/** Remembers the result of every agent call. Until a call returns, its cost is unknown. */
function track(agent: Agent, calls: Call[]): Agent {
  return async (request) => {
    const index = calls.length;
    const pending = { message: 'The agent did not return.', costUsd: null, turns: 0, denied: [] };
    const { step } = request;
    calls.push({ step, outcome: 'error', ...pending });
    let result: AgentResult;
    try {
      result = await agent(request);
    } catch (error) {
      result = { outcome: 'error', ...pending, message: messageOf(error) };
    }
    calls[index] = { ...result, step };
    return result;
  };
}

/** Fails if a technical problem stopped the work. That says nothing about either side. */
function requireRealResult(calls: AgentResult[], problem: string): void {
  if (calls.length === 0) throw new Error(problem);
  for (const { outcome, message, costUsd } of calls) {
    if (outcome === 'error' || outcome === 'stopped') throw new Error(message);
    if (costUsd === null) throw new Error('the cost of an agent call is unknown');
  }
}

function sumCosts(calls: AgentResult[], { config }: EvalTask) {
  const costKnown = calls.every(({ costUsd }) => costUsd !== null);
  const sum = calls.reduce((total, { costUsd }) => total + (costUsd ?? 0), 0);
  return { costKnown, costUsd: costKnown ? sum : Math.max(sum, config.maxBudgetUsd) };
}
