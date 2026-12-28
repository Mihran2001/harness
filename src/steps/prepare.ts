import { randomBytes } from 'node:crypto';
import { realpathSync } from 'node:fs';
import path from 'node:path';
import { describeFailure, runCapturedCommand } from '../command.ts';
import { CONFIG_FILE, parseConfig, type Config } from '../config.ts';
import { EXIT, StopError } from '../exit.ts';
import {
  addWorktree,
  excludeLocally,
  findHead,
  findRoot,
  readCommittedFile,
  uncommittedChanges,
} from '../git.ts';

export interface Workspace {
  runId: string;
  baseCommit: string;
  branch: string;
  worktree: string;
  config: Config;
  /** True if the project has changes that this run does not include. */
  hasUncommittedChanges: boolean;
}

/** Fails unless the folder is the root of a git repository. */
export function requireRoot(project: string): string {
  const root = findRoot(project);
  if (root === undefined) {
    throw new StopError(`${project} is not in a git repository.`, EXIT.usage);
  }
  if (realpathSync(project) !== realpathSync(root)) {
    throw new StopError(`Run harness from the root of the repository: ${root}`, EXIT.usage);
  }
  return root;
}

/**
 * Checks the project and creates a branch and worktree for a new run.
 * Evals give their own config. Otherwise it comes from the project.
 */
export function prepare(project: string, home: string, given?: Config): Workspace {
  const root = requireRoot(project);
  const baseCommit = findHead(project);
  if (baseCommit === undefined) {
    throw new StopError('The repository has no commits yet. Make one first.', EXIT.usage);
  }
  const config = given ?? readConfig(project, baseCommit);

  excludeLocally(project, '.harness/');
  const runId = createRunId();
  const branch = `harness/${runId}`;
  const worktree = path.join(home, 'worktrees', path.basename(root), runId);
  addWorktree(project, worktree, branch, baseCommit);
  const hasUncommittedChanges = uncommittedChanges(project) !== '';
  return { runId, baseCommit, branch, worktree, config, hasUncommittedChanges };
}

/** Reads from the commit, so that nothing done during the run can change it. */
function readConfig(project: string, commit: string): Config {
  const configText = readCommittedFile(project, commit, CONFIG_FILE);
  if (configText === undefined) {
    throw new StopError(`${CONFIG_FILE} is not committed. Commit it, then try again.`, EXIT.usage);
  }
  return parseConfig(configText);
}

/** Runs the project's setup command in the worktree. */
export async function setUp(
  command: string,
  worktree: string,
  onOutput: (text: string) => void,
  signal: AbortSignal,
): Promise<void> {
  const result = await runCapturedCommand(command, worktree, onOutput, signal);
  if (result.code !== 0) {
    throw new StopError(`setup ${describeFailure(result)}: ${command}`, EXIT.failed);
  }
  const leftovers = uncommittedChanges(worktree);
  if (leftovers !== '') {
    throw new StopError(
      'setup left changes that would end up in the commit. ' +
        `Add them to .gitignore or change the setup command:\n${leftovers}`,
      EXIT.failed,
    );
  }
}

export function isRunId(text: string): boolean {
  return /^\d{8}-\d{6}-[0-9a-f]{4}$/.test(text);
}

/** For example 20261228-004512-3fa9. Sorts by time. */
export function createRunId(): string {
  const [date = '', time = ''] = new Date().toISOString().replace(/[-:]/g, '').split(/[T.]/);
  return `${date}-${time}-${randomBytes(2).toString('hex')}`;
}
