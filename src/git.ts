import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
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

/** Commits everything in the folder. The project's git hooks run as usual. */
export function commitAll(folder: string, message: string): void {
  git(folder, ['add', '-A']);
  git(folder, ['commit', '-F', '-'], message);
}

export function changedFiles(folder: string, from: string, to: string): string {
  return git(folder, ['diff', '--name-status', from, to]);
}

/** Ignores a pattern in this repository only, without changing .gitignore. */
export function excludeLocally(folder: string, pattern: string): void {
  const file = path.resolve(folder, git(folder, ['rev-parse', '--git-path', 'info/exclude']));
  const content = existsSync(file) ? readFileSync(file, 'utf8') : '';
  if (content.split('\n').includes(pattern)) return;
  mkdirSync(path.dirname(file), { recursive: true });
  appendFileSync(file, `${content === '' || content.endsWith('\n') ? '' : '\n'}${pattern}\n`);
}
