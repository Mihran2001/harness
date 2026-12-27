import { existsSync } from 'node:fs';
import { deleteEmptyBranch, removeWorktree, uncommittedChanges } from './git.ts';
import { formatCost } from './log.ts';
import { findRunIds, isActive, loadState, requireInactive, type RunState } from './state.ts';

/** Describes all runs of a project, one per line, oldest first. */
export function listRuns(project: string): string {
  const lines = findRunIds(project).map((runId) => {
    let state: RunState;
    try {
      state = loadState(project, runId);
    } catch {
      return `${runId}  unreadable, may come from another version`;
    }
    return [
      runId,
      describeStatus(state),
      formatCost(state),
      state.task.replace(/\s+/g, ' ').slice(0, 60),
      ...(existsSync(state.worktree) ? [] : ['(cleaned)']),
    ].join('  ');
  });
  return lines.length === 0 ? 'No runs in this project.' : lines.join('\n');
}

function describeStatus(state: RunState): string {
  const status = state.status === 'running' && !isActive(state) ? 'interrupted' : state.status;
  return state.step === 'end' ? status : `${status} at ${state.step}`;
}

/**
 * Removes a run's worktree, and its branch if that has no commits. The log stays.
 * Returns false if the user wants to keep uncommitted work.
 */
export async function cleanRun(
  project: string,
  runId: string,
  confirm: (question: string) => Promise<boolean>,
): Promise<boolean> {
  const state = loadState(project, runId);
  requireInactive(state);
  if (existsSync(state.worktree)) {
    const changes = uncommittedChanges(state.worktree);
    if (
      changes !== '' &&
      !(await confirm(`This run has work that is not committed:\n${changes}\nDelete it for good?`))
    ) {
      return false;
    }
    removeWorktree(project, state.worktree);
  }
  deleteEmptyBranch(project, state.branch, state.baseCommit);
  return true;
}
