import { EXIT, StopError } from '../exit.ts';
import { changedFiles, commitAll, findHead, uncommittedChanges } from '../git.ts';
import type { RunState } from '../state.ts';
import type { Plan } from './plan.ts';

/** Commits the result on the run's branch and returns the list of changed files. */
export function deliver(state: RunState, plan: Plan): string {
  const { worktree, baseCommit } = state;
  if (findHead(worktree) !== baseCommit) {
    throw new StopError('The agent made a commit itself. Check the branch yourself.', EXIT.failed);
  }
  if (uncommittedChanges(worktree) === '') {
    throw new StopError('The checks passed, but the agent changed nothing.', EXIT.failed);
  }
  commitAll(worktree, commitMessage(state, plan));
  return changedFiles(worktree, baseCommit, 'HEAD');
}

function commitMessage({ task, runId }: RunState, plan: Plan): string {
  const summary = plan.summary.trim().replace(/\s+/g, ' ');
  const title = summary.length > 72 ? `${summary.slice(0, 69)}...` : summary;
  return `${title}\n\nTask: ${task}\n\nHarness-Run: ${runId}\n`;
}
