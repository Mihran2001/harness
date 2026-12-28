import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';

function tryGit(folder: string, args: string[], input?: string) {
  const result = spawnSync('git', ['-c', 'core.quotePath=false', ...args], {
    cwd: folder,
    encoding: 'utf8',
    maxBuffer: 100 * 1024 * 1024,
    ...(input === undefined ? {} : { input }),
  });
  if (result.error) throw result.error;
  return result;
}

/** Runs git and returns its output. Throws with git's own message if it fails. */
function git(folder: string, args: string[], input?: string): string {
  const { status, stdout, stderr } = tryGit(folder, args, input);
  if (status !== 0) {
    throw new Error(`git ${args[0] ?? ''} failed: ${(stderr || stdout).trim()}`);
  }
  return stdout.trimEnd();
}

/** Returns the repository's root folder, or undefined outside a repository's files. */
export function findRoot(folder: string): string | undefined {
  const { status, stdout } = tryGit(folder, ['rev-parse', '--show-toplevel']);
  return status === 0 ? stdout.trimEnd() : undefined;
}

/** Returns the current commit, or undefined if there are no commits yet. */
export function findHead(folder: string): string | undefined {
  const { status, stdout } = tryGit(folder, ['rev-parse', '--verify', '--quiet', 'HEAD']);
  return status === 0 ? stdout.trimEnd() : undefined;
}

export function readCommittedFile(folder: string, commit: string, file: string): string | undefined {
  const { status, stdout } = tryGit(folder, ['show', `${commit}:${file}`]);
  return status === 0 ? stdout : undefined;
}

/** Lists uncommitted changes, including new files that git does not ignore. */
export function uncommittedChanges(folder: string): string {
  return git(folder, ['status', '--porcelain']);
}

export function addWorktree(folder: string, worktree: string, branch: string, commit: string): void {
  git(folder, ['worktree', 'add', '-b', branch, worktree, commit]);
}

/** Commits what is staged. The project's git hooks run as usual. */
export function commitStaged(folder: string, message: string): void {
  git(folder, ['commit', '-F', '-'], message);
}

/**
 * Stages everything and lists each path that would be committed on top of a commit.
 * Without rename detection, a moved file is listed under its old and its new name.
 */
export function stageAll(folder: string, commit: string): string[] {
  git(folder, ['add', '-A']);
  const output = git(folder, ['diff', '--cached', '--no-renames', '--name-only', '-z', commit]);
  return output.split('\0').filter((file) => file !== '');
}

export function changedFiles(folder: string, from: string, to: string): string {
  return git(folder, ['diff', '--name-status', from, to]);
}

export function removeWorktree(folder: string, worktree: string): void {
  git(folder, ['worktree', 'remove', '--force', worktree]);
}

/** Deletes a branch if it has no commits after the given one. Returns true if it did. */
export function deleteEmptyBranch(folder: string, branch: string, commit: string): boolean {
  git(folder, ['worktree', 'prune']);
  const { stdout } = tryGit(folder, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`]);
  if (stdout.trimEnd() !== commit) return false;
  git(folder, ['branch', '-D', branch]);
  return true;
}

export function hasCommit(folder: string, commit: string): boolean {
  return existsSync(folder) && tryGit(folder, ['cat-file', '-e', `${commit}^{commit}`]).status === 0;
}

/** Puts a commit's files into an empty folder, as a new repository with one commit. */
export function exportCommit(folder: string, commit: string, target: string): void {
  const archive = path.join(target, '.export.tar');
  git(folder, ['archive', '--format=tar', `--output=${archive}`, commit]);
  const { status, stderr } = spawnSync('tar', ['-xf', archive], { cwd: target, encoding: 'utf8' });
  if (status !== 0) throw new Error(`tar failed: ${stderr.trim()}`);
  rmSync(archive);

  git(target, ['init', '--quiet', '--initial-branch=main']);
  for (const [name, value] of [
    ['user.name', 'harness eval'],
    ['user.email', 'eval@localhost'],
    ['commit.gpgsign', 'false'],
  ] as const) {
    git(target, ['config', name, value]);
  }
  // With --force, also files that the project commits although it ignores them.
  git(target, ['add', '--all', '--force']);
  git(target, ['commit', '--quiet', '--no-verify', '--message=start']);
}

/** Returns all changes since a commit, including new files, as a patch. */
export function createPatch(folder: string, commit: string): string {
  git(folder, ['add', '-A']);
  // Not trimmed, because a patch can end with a blank line that belongs to it.
  const { status, stdout, stderr } = tryGit(folder, ['diff', '--cached', '--binary', commit]);
  if (status !== 0) throw new Error(`git diff failed: ${stderr.trim()}`);
  return stdout;
}

/** Applies a patch to a folder's files, without staging them. */
export function applyPatch(folder: string, patch: string): void {
  if (patch !== '') git(folder, ['apply', '--whitespace=nowarn', '-'], patch);
}

/** Returns the staged changes since a commit for reading, without the content of binary files. */
export function stagedDiff(folder: string, commit: string): string {
  return git(folder, ['diff', '--cached', commit]);
}

/** Returns the current branch, or undefined if no branch is checked out. */
export function currentBranch(folder: string): string | undefined {
  return git(folder, ['branch', '--show-current']) || undefined;
}

export function isOnRemote(folder: string, remote: string, branch: string): boolean {
  return tryGit(folder, ['ls-remote', '--exit-code', remote, `refs/heads/${branch}`]).status === 0;
}

export function pushBranch(folder: string, remote: string, branch: string): void {
  git(folder, ['push', remote, `refs/heads/${branch}:refs/heads/${branch}`]);
}

/** Ignores a pattern in this repository only, without changing .gitignore. */
export function excludeLocally(folder: string, pattern: string): void {
  const file = path.resolve(folder, git(folder, ['rev-parse', '--git-path', 'info/exclude']));
  const content = existsSync(file) ? readFileSync(file, 'utf8') : '';
  if (content.split('\n').includes(pattern)) return;
  mkdirSync(path.dirname(file), { recursive: true });
  appendFileSync(file, `${content === '' || content.endsWith('\n') ? '' : '\n'}${pattern}\n`);
}

/** Clones only the current commit into an empty folder, without a link back to the project. */
export function cloneCommit(folder: string, commit: string, target: string): void {
  git(folder, [
    ...['clone', '--quiet', '--depth=1', '--no-tags', '--template='],
    ...[`file://${path.resolve(folder)}`, target],
  ]);
  if (findHead(target) !== commit) throw new Error('the project changed while it was being copied');
  git(target, ['remote', 'remove', 'origin']);
  for (const name of ['user.name', 'user.email']) {
    const { status, stdout } = tryGit(folder, ['config', name]);
    if (status === 0) git(target, ['config', name, stdout.trimEnd()]);
  }
}

/** Creates a branch from a bundle that holds exactly one new commit, if its files are accepted. */
export function importBranch(
  folder: string,
  bundle: string,
  branch: string,
  parent: string,
  inspect: (files: string[]) => void,
): void {
  const ref = `refs/heads/${branch}`;
  git(folder, ['-c', 'fetch.fsckObjects=true', 'fetch', '--quiet', '--no-tags', bundle, ref]);
  const commit = git(folder, ['rev-parse', 'FETCH_HEAD']);
  if (git(folder, ['rev-list', '--parents', '-1', commit]) !== `${commit} ${parent}`) {
    throw new Error('the branch does not hold exactly one new commit');
  }
  const names = git(folder, ['diff', '--no-renames', '--name-only', '-z', parent, commit]);
  inspect(names.split('\0').filter((file) => file !== ''));
  git(folder, ['branch', branch, commit]);
}
