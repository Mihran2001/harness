import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { configSchema } from './config.ts';
import { EXIT, StopError } from './exit.ts';
import { planSchema } from './steps/plan.ts';
import { isRunId } from './steps/prepare.ts';
import { findingSchema } from './steps/review.ts';

const stateSchema = z.strictObject({
  runId: z.string(),
  task: z.string(),
  status: z.enum(['running', 'succeeded', 'failed', 'stopped']),
  /** The next step to do. "end" means that nothing is left to do or to try. */
  step: z.enum([
    'setup',
    'plan',
    'approve',
    'implement',
    'check',
    'review',
    'deliver',
    'pr',
    'end',
  ]),
  /** The harness process that works, or last worked, on this run. */
  pid: z.number(),
  baseCommit: z.string(),
  branch: z.string(),
  worktree: z.string(),
  config: configSchema,
  startedAt: z.string(),
  durationMs: z.number(),
  /** Skips the plan approval. */
  quick: z.boolean(),
  /** The branch that a pull request should go to, or null for no pull request. */
  prBase: z.string().nullable(),
  plan: planSchema.nullable(),
  /** The user's feedback on the plan, while a new one is being made. */
  feedback: z.string().nullable(),
  /** Number of implement attempts so far. */
  attempts: z.number(),
  /** The end of the last failed check's output. */
  failedOutput: z.string().nullable(),
  /** What the review found, or null if there was none. Missing in older runs. */
  review: z.array(findingSchema).nullable().default(null),
  /** The script changes that the user has accepted. */
  approvedScripts: z.string(),
  /** Estimated cost of all steps whose cost is known. */
  costUsd: z.number(),
  /** Number of agent steps whose cost is not known. */
  unknownCosts: z.number(),
  /** How many of those the user has agreed to continue with. */
  acceptedUnknownCosts: z.number(),
});

export type RunState = z.infer<typeof stateSchema>;

export function runFolder(project: string, runId: string): string {
  return path.join(project, '.harness', 'runs', runId);
}

/** Replaces the file in one step, so that a crash cannot leave half of it. */
export function saveState(folder: string, state: RunState): void {
  mkdirSync(folder, { recursive: true });
  const file = path.join(folder, 'state.json');
  writeFileSync(`${file}.tmp`, `${JSON.stringify(state, null, 2)}\n`);
  renameSync(`${file}.tmp`, file);
}

export function loadState(project: string, runId: string): RunState {
  const file = path.join(runFolder(project, runId), 'state.json');
  // The id becomes part of a path, so accept only real run ids.
  if (!isRunId(runId) || !existsSync(file)) {
    throw new StopError(`There is no run ${runId} here. See "harness list".`, EXIT.usage);
  }
  try {
    return stateSchema.parse(JSON.parse(readFileSync(file, 'utf8')));
  } catch {
    throw new StopError(
      `The state of run ${runId} is unreadable. It may come from another version: ${file}`,
      EXIT.failed,
    );
  }
}

/** Returns the ids of all runs, oldest first. */
export function findRunIds(project: string): string[] {
  const folder = path.join(project, '.harness', 'runs');
  return existsSync(folder) ? readdirSync(folder).sort() : [];
}

/** True if the run's harness process still exists. */
export function isActive({ status, pid }: RunState): boolean {
  if (status !== 'running' || pid === process.pid) return false;
  // The system reuses process ids, so check that this one still belongs to harness.
  const { stdout } = spawnSync('ps', ['-o', 'command=', '-p', String(pid)], { encoding: 'utf8' });
  return stdout.includes('harness');
}

export function requireInactive(state: RunState): void {
  if (isActive(state)) {
    throw new StopError(
      `Run ${state.runId} is still running, in process ${String(state.pid)}.`,
      EXIT.usage,
    );
  }
}
