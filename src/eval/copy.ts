import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { exportCommit, readCommittedFile } from '../git.ts';
import type { EvalTask } from './tasks.ts';

/** Copies a commit's files into a new repository without the project's history. */
export function makeCopy(task: EvalTask, commit: string, folder: string): void {
  mkdirSync(folder, { recursive: true });
  exportCommit(task.repository, commit, folder);
}

/** Adds the hidden tests, replacing what the agent may have put in their place. */
export function addHiddenTests({ repository, solution, tests }: EvalTask, folder: string): void {
  for (const test of tests) {
    const content = readCommittedFile(repository, solution, test);
    if (content === undefined) throw new Error(`${test} is not in commit ${solution}`);
    const file = path.join(folder, test);
    rmSync(file, { recursive: true, force: true });
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, content);
  }
}

export function removeFolder(folder: string): void {
  rmSync(folder, { recursive: true, force: true, maxRetries: 3 });
}
