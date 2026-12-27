import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Config } from './config.ts';
import type { Plan } from './steps/plan.ts';

export interface RunState {
  runId: string;
  task: string;
  status: 'running' | 'succeeded' | 'failed' | 'stopped';
  baseCommit: string;
  branch: string;
  worktree: string;
  config: Config;
  startedAt: string;
  /** The approved plan. */
  plan: Plan | null;
  /** Number of implement attempts so far. */
  attempts: number;
  /** Estimated cost so far, or null once any part of it is unknown. */
  costUsd: number | null;
}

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
