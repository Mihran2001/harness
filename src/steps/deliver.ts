import { EXIT, StopError } from '../exit.ts';
import { commitStaged, findHead } from '../git.ts';
import type { RunState } from '../state.ts';
import type { Plan } from './plan.ts';

/** Commits the staged result on the run's branch. */
export function deliver(state: RunState, plan: Plan, files: string[]): void {
  if (findHead(state.worktree) !== state.baseCommit) {
    throw new StopError('The agent made a commit itself. Check the branch yourself.', EXIT.failed);
  }
  if (files.length === 0) {
    throw new StopError('The checks passed, but the agent changed nothing.', EXIT.failed);
  }
  const { task, runId } = state;
  commitStaged(
    state.worktree,
    `${commitTitle(plan)}\n\nTask: ${task}\n\nHarness-Run: ${runId}\n`,
  );
}

export function commitTitle(plan: Plan): string {
  const summary = plan.summary.trim().replace(/\s+/g, ' ');
  return summary.length > 72 ? `${summary.slice(0, 69)}...` : summary;
}
