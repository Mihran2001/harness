import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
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
