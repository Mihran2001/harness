import type { Agent, AgentRequest, AgentResult } from './agent.ts';
import { EXIT, StopError, type ExitCode } from './exit.ts';
import { formatCost, formatTime, openLog, type LogEvent } from './log.ts';
import { runFolder, saveState, type RunState } from './state.ts';
import type { Decision } from './steps/approve.ts';
import { check } from './steps/check.ts';
import { deliver } from './steps/deliver.ts';
import { implement } from './steps/implement.ts';
import { makePlan, type Plan, type PlanFeedback } from './steps/plan.ts';
import { prepare, setUp } from './steps/prepare.ts';

const MAX_ATTEMPTS = 3;

export interface Ui {
  /** Shows a harness message. */
  report: (message: string) => void;
  /** Passes on output from the project's own commands. */
  output: (text: string) => void;
  approve: (plan: Plan) => Promise<Decision>;
}

export interface RunOptions {
  task: string;
  folder: string;
  /** Folder for worktrees, normally ~/.harness. */
  home: string;
  agent: Agent;
  ui: Ui;
}

/** Calls the agent within the run's limits and returns its structured output. */
export type RunAgent = (
  request: Omit<AgentRequest, 'folder' | 'maxBudgetUsd' | 'onActivity'>,
) => Promise<unknown>;

interface Run {
  state: RunState;
  save: () => void;
  log: LogEvent;
  agent: Agent;
  ui: Ui;
}

/**
 * Takes one task through all steps. Throws only if the run could not start.
 * After that, every problem is reported and the worktree is kept.
 */
export async function runTask({ task, folder, home, agent, ui }: RunOptions): Promise<ExitCode> {
  const started = Date.now();
  const { hasUncommittedChanges, ...workspace } = prepare(folder, home);
  const state: RunState = {
    ...workspace,
    task,
    status: 'running',
    startedAt: new Date(started).toISOString(),
    plan: null,
    attempts: 0,
    costUsd: 0,
  };
  const logFolder = runFolder(folder, state.runId);
  const save = () => {
    saveState(logFolder, state);
  };
  save();
  const log = openLog(logFolder);
  log('started', { runId: state.runId, task, baseCommit: state.baseCommit });
  ui.report(`run ${state.runId} started on branch ${state.branch}`);
  if (hasUncommittedChanges) {
    ui.report('warning: your uncommitted changes are not included in this run');
  }

  let exitCode: ExitCode = EXIT.success;
  let files = '';
  let problem = '';
  try {
    files = await runSteps({ state, save, log, agent, ui });
    state.status = 'succeeded';
  } catch (error) {
    exitCode = error instanceof StopError ? error.exitCode : EXIT.failed;
    problem = error instanceof Error ? error.message : String(error);
    state.status = exitCode === EXIT.stopped ? 'stopped' : 'failed';
  }
  save();

  const durationMs = Date.now() - started;
  log('finished', {
    status: state.status,
    costUsd: state.costUsd,
    durationMs,
    ...(problem && { problem }),
  });
  ui.report(
    [
      problem ? `run ${state.status}: ${problem}` : 'run succeeded',
      ...(files ? [`changed files:\n${files}`] : []),
      `branch: ${state.branch}`,
      `worktree: ${state.worktree}`,
      `log: ${logFolder}`,
      `time: ${formatTime(durationMs)}`,
      `cost: ${formatCost(state.costUsd)}`,
    ].join('\n'),
  );
  return exitCode;
}

/** Runs all steps in order and returns the changed files. Throws to stop the run. */
async function runSteps(run: Run): Promise<string> {
  const { state, log, ui } = run;
  const { task, worktree, config } = state;
  const runAgent: RunAgent = (request) => runAgentStep(run, request);

  ui.report(`setup: ${config.setup}`);
  await setUp(config.setup, worktree, ui.output);
  log('setup');

  const plan = await planUntilApproved(run, runAgent);
  state.plan = plan;
  run.save();

  let failedOutput: string | undefined;
  while (state.attempts < MAX_ATTEMPTS) {
    state.attempts += 1;
    run.save();
    ui.report(`implementing, attempt ${String(state.attempts)} of ${String(MAX_ATTEMPTS)}`);
    await implement(runAgent, task, plan, failedOutput);

    ui.report(`checking: ${config.verify.full}`);
    const { passed, code, tail } = await check(config.verify.full, worktree, ui.output);
    log('check', { attempt: state.attempts, passed, code });
    if (passed) return deliver(state, plan);
    ui.report('the checks failed');
    failedOutput = tail;
  }
  throw new StopError(
    `the checks still fail after ${String(MAX_ATTEMPTS)} attempts. Nothing was committed.`,
    EXIT.failed,
  );
}

async function planUntilApproved({ state, log, ui }: Run, runAgent: RunAgent): Promise<Plan> {
  let previous: PlanFeedback | undefined;
  for (;;) {
    ui.report('planning');
    const plan = await makePlan(runAgent, state.task, previous);
    const decision = await ui.approve(plan);
    log('approval', { decision: decision.kind, plan });
    if (decision.kind === 'approve') return plan;
    if (decision.kind === 'cancel') throw new StopError('you cancelled the plan', EXIT.stopped);
    previous = { plan, feedback: decision.text };
  }
}

async function runAgentStep(run: Run, request: Parameters<RunAgent>[0]): Promise<unknown> {
  const { state, log, ui } = run;
  const limit = state.config.maxBudgetUsd;
  // costUsd cannot be null here: an unknown cost stops the run below.
  const left = limit - (state.costUsd ?? limit);
  if (left <= 0) throw budgetError(limit);

  const started = Date.now();
  let result: AgentResult;
  try {
    result = await run.agent({
      ...request,
      folder: state.worktree,
      maxBudgetUsd: left,
      onActivity: (text) => {
        ui.report(`  ${text}`);
      },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    result = { outcome: 'error', message, costUsd: null, turns: 0, denied: [] };
  }

  const { outcome, message, costUsd, turns, denied } = result;
  state.costUsd = costUsd === null || state.costUsd === null ? null : state.costUsd + costUsd;
  run.save();
  log('agent', {
    step: request.step,
    outcome,
    costUsd,
    turns,
    denied,
    durationMs: Date.now() - started,
    ...(outcome !== 'success' && { message }),
  });

  switch (outcome) {
    case 'budget_limit':
      throw budgetError(limit);
    case 'turn_limit':
      throw new StopError(
        `the ${request.step} step reached its turn limit of ${String(request.maxTurns)}`,
        EXIT.stopped,
      );
    case 'error':
      throw new StopError(`the agent failed: ${message}`, EXIT.failed);
    case 'success':
      if (costUsd === null) {
        throw new StopError(
          'the cost of the last step is unknown, so the money limit cannot be kept',
          EXIT.failed,
        );
      }
      return result.output;
  }
}

function budgetError(limit: number): StopError {
  return new StopError(`the run reached its money limit of $${String(limit)}`, EXIT.stopped);
}
