import { existsSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Agent, AgentRequest, AgentResult } from './agent.ts';
import type { Config } from './config.ts';
import { EXIT, messageOf, StopError, stoppedByUser, type ExitCode } from './exit.ts';
import { changedFiles, createPatch, stageAll, stagedDiff } from './git.ts';
import { describeScriptChanges, findProtected, refuseEdit } from './guard.ts';
import {
  formatCost,
  formatTime,
  openLog,
  openOutputLog,
  readSavedTail,
  type LogEvent,
  type OutputLog,
} from './log.ts';
import { openPullRequest, preparePullRequest } from './pr.ts';
import { loadState, requireInactive, runFolder, saveState, type RunState } from './state.ts';
import { formatPlan, type Decision } from './steps/approve.ts';
import { check } from './steps/check.ts';
import { deliver } from './steps/deliver.ts';
import { implement } from './steps/implement.ts';
import { makePlan, type Plan } from './steps/plan.ts';
import { prepare, requireRoot, setUp } from './steps/prepare.ts';
import { findSerious, formatFinding, review, REVIEWED_PATCH } from './steps/review.ts';

export const MAX_ATTEMPTS = 3;

export interface Ui {
  /** Shows a harness message. */
  report: (message: string) => void;
  /** Shows the end of a failed command's output. */
  output: (text: string) => void;
  approve: (plan: Plan) => Promise<Decision>;
  /** Asks a yes/no question. */
  confirm: (question: string) => Promise<boolean>;
}

interface CommonOptions {
  folder: string;
  agent: Agent;
  ui: Ui;
  /** Stops the run when aborted. */
  signal: AbortSignal;
  /** Never asks: skips the plan approval, and takes every question as no. */
  unattended?: boolean;
}

export interface RunOptions extends CommonOptions {
  task: string;
  /** Used instead of the project's harness.json, for evals. */
  config?: Config;
  /** Folder for worktrees, normally ~/.harness. */
  home: string;
  /** Skips the plan approval, but not the checks or the protection. */
  quick: boolean;
  /** Pushes the branch and opens a pull request at the end. */
  pr: boolean;
}

export interface ResumeOptions extends CommonOptions {
  runId: string;
}

/** Calls the agent within the run's limits and returns its structured output. */
export type RunAgent = (
  request: Omit<AgentRequest, 'folder' | 'maxBudgetUsd' | 'onActivity' | 'refuseEdit' | 'signal'>,
) => Promise<unknown>;

interface Run extends CommonOptions {
  state: RunState;
  save: () => void;
  log: LogEvent;
}

/** Takes a new task through all steps. Throws only if the run could not start. */
export async function runTask({
  task,
  config,
  home,
  quick,
  pr,
  ...given
}: RunOptions): Promise<ExitCode> {
  const { folder, unattended = false } = given;
  const ui = unattended ? withoutAnswers(given.ui) : given.ui;
  const options = { ...given, ui };
  requireRoot(folder);
  const prBase = pr ? preparePullRequest(folder) : null;
  const { hasUncommittedChanges, ...workspace } = prepare(folder, home, config);
  const state: RunState = {
    ...workspace,
    task,
    quick: quick || unattended,
    prBase,
    status: 'running',
    step: 'setup',
    pid: process.pid,
    startedAt: new Date().toISOString(),
    durationMs: 0,
    plan: null,
    feedback: null,
    attempts: 0,
    failedOutput: null,
    review: null,
    approvedScripts: '',
    costUsd: 0,
    unknownCosts: 0,
    acceptedUnknownCosts: 0,
  };
  const run = openRun(options, state);
  run.log('started', { runId: state.runId, task, baseCommit: state.baseCommit });
  ui.report(`run ${state.runId} started on branch ${state.branch}`);
  if (hasUncommittedChanges) {
    ui.report('warning: your uncommitted changes are not included in this run');
  }
  return finish(run);
}

function withoutAnswers(ui: Ui): Ui {
  return {
    ...ui,
    confirm: (question) => {
      ui.report(`${question}\nNobody is here to answer, so the answer is no.`);
      return Promise.resolve(false);
    },
  };
}

/** Continues a run after its last finished step. Throws only if that is not possible. */
export function resumeTask({ runId, ...options }: ResumeOptions): Promise<ExitCode> {
  requireRoot(options.folder);
  const state = loadState(options.folder, runId);
  requireInactive(state);
  if (state.step === 'end') {
    const reason = state.status === 'succeeded' ? 'already succeeded' : 'has no attempts left';
    throw new StopError(`Run ${runId} ${reason}.`, EXIT.usage);
  }
  if (!existsSync(state.worktree)) {
    throw new StopError(`The worktree of run ${runId} is gone: ${state.worktree}`, EXIT.usage);
  }

  state.status = 'running';
  state.pid = process.pid;
  const run = openRun(options, state);
  run.log('resumed', { step: state.step });
  options.ui.report(`run ${runId} continues with the step "${state.step}"`);
  return finish(run);
}

function openRun(options: CommonOptions, state: RunState): Run {
  const folder = runFolder(options.folder, state.runId);
  const save = () => {
    saveState(folder, state);
  };
  save();
  return { ...options, state, save, log: openLog(folder) };
}

/** Does all steps that are left, then reports the result. The worktree is always kept. */
async function finish(run: Run): Promise<ExitCode> {
  const { state, ui, signal, unattended = false } = run;
  const started = Date.now();
  let exitCode: ExitCode = EXIT.success;
  let problem = '';
  try {
    await confirmUnknownCosts(run);
    while (state.step !== 'end') {
      if (signal.aborted) throw stoppedByUser();
      await doStep(run);
      run.save();
    }
    state.status = 'succeeded';
  } catch (caught) {
    // Ctrl+C can also end a child process first. Wait until our own signal has arrived.
    await new Promise((resolve) => setImmediate(resolve));
    const error = signal.aborted ? stoppedByUser() : caught;
    exitCode = error instanceof StopError ? error.exitCode : EXIT.failed;
    problem = messageOf(error);
    state.status = exitCode === EXIT.stopped ? 'stopped' : 'failed';
  }
  const canContinue = state.step !== 'end' && state.costUsd < state.config.maxBudgetUsd;
  const durationMs = Date.now() - started;
  state.durationMs += durationMs;
  run.save();

  run.log('finished', {
    status: state.status,
    costUsd: state.costUsd,
    unknownCosts: state.unknownCosts,
    durationMs,
    ...(problem && { problem }),
  });
  ui.report(
    [
      problem ? `run ${state.status}: ${problem}` : 'run succeeded',
      ...(problem ? [] : [`changed files:\n${changedFiles(state.worktree, state.baseCommit, 'HEAD')}`]),
      // These go away with the container. "harness box" reports what it brings back.
      ...(unattended
        ? []
        : [`branch: ${state.branch}`, `worktree: ${state.worktree}`, `log: ${logFolder(run)}`]),
      `time: ${formatTime(state.durationMs)}`,
      `cost: ${formatCost(state)}`,
      ...(canContinue && !unattended ? [`to continue: harness resume ${state.runId}`] : []),
    ].join('\n'),
  );
  return exitCode;
}

/** An unknown cost never counts as zero without the user's consent. */
async function confirmUnknownCosts({ state, ui, save }: Run): Promise<void> {
  if (state.unknownCosts === state.acceptedUnknownCosts) return;
  const left = state.config.maxBudgetUsd - state.costUsd;
  const agreed = await ui.confirm(
    `The cost of ${String(state.unknownCosts)} agent step(s) in this run is unknown. ` +
      `Going by the known costs, $${left.toFixed(2)} of $${state.config.maxBudgetUsd.toFixed(2)} ` +
      'is left, but the run may spend more than its limit in total. Continue?',
  );
  if (!agreed) throw new StopError('the cost is unknown and you chose to stop', EXIT.stopped);
  state.acceptedUnknownCosts = state.unknownCosts;
  save();
}

/** Does the next step and moves the state on. If it throws, the step can be repeated. */
async function doStep(run: Run): Promise<void> {
  const { state, log, ui, signal } = run;
  const { task, worktree, config } = state;
  const runAgent: RunAgent = (request) => runAgentStep(run, request);

  switch (state.step) {
    case 'setup':
      ui.report(`setup: ${config.setup}`);
      await setUpWithLog(run);
      log('setup');
      state.step = 'plan';
      return;

    case 'plan': {
      ui.report('planning');
      const { plan, feedback } = state;
      const previous = plan && feedback !== null ? { plan, feedback } : undefined;
      state.plan = await makePlan(runAgent, {
        task,
        protectedFiles: config.protected,
        previous,
      });
      state.feedback = null;
      state.step = 'approve';
      return;
    }

    case 'approve': {
      const plan = requirePlan(state);
      let decision: Decision;
      if (state.quick) {
        ui.report(`${formatPlan(plan)}\n`);
        decision = { kind: 'approve' };
      } else {
        decision = await ui.approve(plan);
      }
      log('approval', { decision: decision.kind, automatic: state.quick, plan });
      if (decision.kind === 'cancel') throw new StopError('you cancelled the plan', EXIT.stopped);
      if (decision.kind === 'feedback') {
        state.feedback = decision.text;
        state.step = 'plan';
        return;
      }
      state.attempts = 1;
      state.step = 'implement';
      return;
    }

    case 'implement':
      ui.report(`implementing, attempt ${String(state.attempts)} of ${String(maxAttempts(state))}`);
      await implement(runAgent, {
        task,
        plan: requirePlan(state),
        protectedFiles: config.protected,
        scripts: config.scripts,
        failedOutput: state.failedOutput,
        findings: findSerious(state.review),
      });
      state.step = 'check';
      return;

    case 'check': {
      await inspectChanges(run);
      ui.report(`checking: ${config.verify.full}`);
      const started = Date.now();
      const output = openOutputLog(logFolder(run), checkLog(state));
      const { passed, code } = await check(config.verify.full, worktree, output.write, signal);
      log('check', { attempt: state.attempts, passed, code });
      if (passed) {
        ui.report(`the checks passed in ${formatTime(Date.now() - started)}`);
        state.step = config.review === true && state.review === null ? 'review' : 'deliver';
        return;
      }
      showFailure(run, output, 'the checks failed');
      if (state.attempts >= maxAttempts(state)) {
        state.step = 'end';
        throw new StopError(
          `the checks still fail after ${String(state.attempts)} attempts. Nothing was committed.`,
          EXIT.failed,
        );
      }
      state.failedOutput = output.tail();
      state.attempts += 1;
      state.step = 'implement';
      return;
    }

    case 'review':
      await reviewResult(run, runAgent);
      return;

    case 'deliver':
      // The checks run the agent's code, so look again right before the commit.
      deliver(state, requirePlan(state), await inspectChanges(run));
      state.step = state.prBase === null ? 'end' : 'pr';
      return;

    case 'pr': {
      if (state.prBase !== null) {
        ui.report('opening a pull request');
        const address = openPullRequest(run.folder, state, requirePlan(state), state.prBase);
        log('pr', { address });
        ui.report(`pull request: ${address}`);
      }
      state.step = 'end';
      return;
    }

    case 'end':
      return;
  }
}

/** Serious findings go back to the implement step. This happens at most once per run. */
async function reviewResult(run: Run, runAgent: RunAgent): Promise<void> {
  const { state, log, ui } = run;
  const { task, worktree, baseCommit, config } = state;
  if ((await inspectChanges(run)).length === 0) {
    // There is nothing to review. The deliver step reports this.
    state.step = 'deliver';
    return;
  }
  ui.report('reviewing');
  writeFileSync(path.join(logFolder(run), REVIEWED_PATCH), createPatch(worktree, baseCommit));
  const findings = await review(runAgent, {
    task,
    plan: requirePlan(state),
    diff: stagedDiff(worktree, baseCommit),
    command: config.verify.full,
    output: readSavedTail(logFolder(run), checkLog(state)),
  });
  log('review', { findings });
  ui.report(
    findings.length === 0
      ? 'the review found nothing'
      : [
          'the review found:',
          ...findings.map((finding) => `  ${finding.severity}: ${formatFinding(finding)}`),
        ].join('\n'),
  );

  state.review = findings;
  if (findSerious(findings).length === 0) {
    state.step = 'deliver';
    return;
  }
  state.failedOutput = null;
  state.attempts += 1;
  state.step = 'implement';
}

/** Fixing what the review found gets one attempt of its own. */
function maxAttempts(state: RunState): number {
  return MAX_ATTEMPTS + (findSerious(state.review).length > 0 ? 1 : 0);
}

function checkLog(state: RunState): string {
  return `check-${String(state.attempts)}`;
}

async function setUpWithLog(run: Run): Promise<void> {
  const { state, ui, signal } = run;
  const started = Date.now();
  const output = openOutputLog(logFolder(run), 'setup');
  try {
    await setUp(state.config.setup, state.worktree, output.write, signal);
  } catch (error) {
    if (!signal.aborted) showFailure(run, output, 'setup failed');
    throw error;
  }
  ui.report(`setup passed in ${formatTime(Date.now() - started)}`);
}

function showFailure({ ui }: Run, output: OutputLog, message: string): void {
  if (output.tail() !== '') ui.output(output.lastLines());
  ui.report(`${message}. Full output: ${output.file}`);
}

function logFolder({ folder, state }: Run): string {
  return runFolder(folder, state.runId);
}

/** Stops the run if protected files changed, and asks about changed scripts. Returns all changes. */
async function inspectChanges({ state, ui, log, save }: Run): Promise<string[]> {
  const { worktree, baseCommit, config } = state;
  const files = stageAll(worktree, baseCommit);
  const violations = findProtected(files, config.protected);
  if (violations.length > 0) {
    log('protected', { files: violations });
    throw new StopError(
      `protected files were changed, so nothing was committed:\n  ${violations.join('\n  ')}`,
      EXIT.failed,
    );
  }

  const scripts = describeScriptChanges(worktree, baseCommit, files);
  if (scripts !== '' && scripts !== state.approvedScripts) {
    const agreed = await ui.confirm(
      `The agent changed package.json scripts. They can change what the checks do:\n${scripts}\n` +
        'Continue with these scripts?',
    );
    log('scripts', { agreed, scripts });
    if (!agreed) throw new StopError('you did not accept the changed scripts', EXIT.stopped);
    state.approvedScripts = scripts;
    save();
  }
  return files;
}

function requirePlan({ plan }: RunState): Plan {
  if (plan === null) throw new Error('This run has no plan.');
  return plan;
}

async function runAgentStep(run: Run, request: Parameters<RunAgent>[0]): Promise<unknown> {
  const { state, log, ui, signal, save } = run;
  const { worktree, config } = state;
  const left = config.maxBudgetUsd - state.costUsd;
  if (left <= 0) throw budgetError(config.maxBudgetUsd);

  // Until the step reports its cost, the cost is unknown. This also covers a crash.
  state.unknownCosts += 1;
  save();
  const started = Date.now();
  let result: AgentResult;
  try {
    result = await run.agent({
      ...request,
      folder: worktree,
      maxBudgetUsd: left,
      onActivity: (text) => {
        ui.report(`  ${text}`);
      },
      refuseEdit: (file) => refuseEdit(file, worktree, config.protected),
      signal,
    });
  } catch (error) {
    result = { outcome: 'error', message: messageOf(error), costUsd: null, turns: 0, denied: [] };
  }

  const { outcome, message, costUsd, turns, denied } = result;
  if (costUsd !== null) {
    state.costUsd += costUsd;
    state.unknownCosts -= 1;
  }
  save();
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
    case 'stopped':
      throw stoppedByUser();
    case 'budget_limit':
      throw budgetError(config.maxBudgetUsd);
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
