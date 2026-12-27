import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { onTestFinished } from 'vitest';

export const validConfig = {
  setup: 'npm ci',
  verify: { quick: 'echo quick-ran', full: 'echo full-ran' },
  protected: ['.env*', 'migrations/**'],
  maxBudgetUsd: 5,
};

/** Creates a temporary project folder that is removed when the test ends. */
export function makeProject(config?: unknown): string {
  const folder = mkdtempSync(path.join(tmpdir(), 'my-harness-'));
  onTestFinished(() => {
    rmSync(folder, { recursive: true, force: true });
  });
  if (config !== undefined) {
    writeConfigText(folder, JSON.stringify(config));
  }
  return folder;
}

export function writeConfigText(folder: string, text: string): void {
  writeFileSync(path.join(folder, 'harness.json'), text);
}

export function git(folder: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd: folder, encoding: 'utf8' }).trim();
}

/** Creates a temporary git repository with one commit that contains the config. */
export function makeRepo(config: unknown = validConfig): string {
  const folder = realpathSync(makeProject(config));
  git(folder, 'init', '-q', '-b', 'main');
  git(folder, 'config', 'user.name', 'Test');
  git(folder, 'config', 'user.email', 'test@example.com');
  git(folder, 'config', 'commit.gpgsign', 'false');
  git(folder, 'add', '-A');
  git(folder, 'commit', '-q', '-m', 'start');
  return folder;
}

export const plan = {
  summary: 'Add a greeting',
  steps: ['Write done.txt'],
  files: ['done.txt'],
  acceptanceChecks: ['done.txt exists'],
  risks: ['No risks'],
  questions: ['Which name?'],
};
