import { spawnSync } from 'node:child_process';
import { EXIT, StopError } from './exit.ts';
import { currentBranch, isOnRemote, pushBranch } from './git.ts';
import type { RunState } from './state.ts';
import { commitTitle } from './steps/deliver.ts';
import type { Plan } from './steps/plan.ts';

const REMOTE = 'origin';

function gh(folder: string, args: string[]) {
  return spawnSync('gh', args, {
    cwd: folder,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, GH_PROMPT_DISABLED: '1' },
  });
}

/** Checks everything a pull request needs, before the run costs money. Returns its base branch. */
export function preparePullRequest(project: string): string {
  const { error, status } = gh(project, ['auth', 'status']);
  if (error) {
    throw new StopError(
      '--pr needs the GitHub CLI "gh". Install it from https://cli.github.com, then run "gh auth login".',
      EXIT.usage,
    );
  }
  if (status !== 0) {
    throw new StopError('gh is not signed in. Run "gh auth login", then try again.', EXIT.usage);
  }
  const base = currentBranch(project);
  if (base === undefined) {
    throw new StopError('--pr needs a branch. No branch is checked out.', EXIT.usage);
  }
  if (!isOnRemote(project, REMOTE, base)) {
    throw new StopError(
      `--pr needs the branch ${base} on the remote "${REMOTE}". Push it first.`,
      EXIT.usage,
    );
  }
  return base;
}

/** Pushes the run's branch, without force, and opens a pull request. Returns its address. */
export function openPullRequest(project: string, state: RunState, plan: Plan, base: string): string {
  pushBranch(project, REMOTE, state.branch);
  const { status, stdout, stderr, error } = gh(project, [
    ...['pr', 'create'],
    ...['--base', base],
    ...['--head', state.branch],
    ...['--title', commitTitle(plan)],
    ...['--body', describe(state, plan)],
  ]);
  if (error) throw error;
  if (status !== 0) {
    throw new Error(`the branch was pushed, but gh failed: ${(stderr || stdout).trim()}`);
  }
  return stdout.trim();
}

function describe({ task, config, runId }: RunState, plan: Plan): string {
  return [
    `**Task:** ${task}`,
    `**Changes**\n\n${plan.steps.map((step) => `- ${step}`).join('\n')}`,
    `**Checks passed:** \`${config.verify.full}\``,
    `Made by my-harness, run ${runId}.`,
  ].join('\n\n');
}
