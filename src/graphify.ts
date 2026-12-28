import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { describeFailure, runCapturedCommand } from './command.ts';
import { EXIT, StopError } from './exit.ts';

/** Commands that only search a map. */
const SEARCH_RULES = ['query', 'explain', 'affected'].map((name) => `Bash(graphify ${name} *)`);

interface Access {
  tools: string[];
  allowedTools: string[];
  maxTurns: number;
}

export function requireGraphify(): void {
  if (spawnSync('graphify', ['--version']).error) {
    throw new StopError(
      'harness.json turns graphify on, but the command "graphify" was not found. ' +
        'Install it, or remove "graphify" from harness.json.',
      EXIT.usage,
    );
  }
}

/** The map is kept with the run's logs, so that it can never become part of the commit. */
export function mapFolder(runFolder: string): string {
  return path.join(runFolder, 'graph');
}

/** Makes a map of the worktree's code. This does not use a model. */
export async function makeMap(
  worktree: string,
  folder: string,
  onOutput: (text: string) => void,
  signal: AbortSignal,
): Promise<void> {
  const command = `GRAPHIFY_OUT=${quote(folder)} graphify update .`;
  const result = await runCapturedCommand(command, worktree, onOutput, signal);
  if (result.code !== 0) throw new StopError(`graphify ${describeFailure(result)}`, EXIT.failed);
}

/** Adds the search commands to what a step may do. */
export function withMap(access: Access): Access {
  return {
    ...access,
    tools: [...new Set([...access.tools, 'Bash'])],
    allowedTools: [...access.allowedTools, ...SEARCH_RULES],
  };
}

export function describeMap(folder: string): string {
  const graph = `--graph ${quote(path.join(folder, 'graph.json'))}`;
  return `
As an exception, you may also run the three commands below. They search a map of the project's code, as it was before this task. Use them to find where something is defined and what depends on it, then read the files themselves. Run each command on its own:

- \`graphify query "<question or names>" ${graph}\` finds related code
- \`graphify explain "<name>" ${graph}\` shows what a function, class or file is connected to
- \`graphify affected "<name>" ${graph}\` shows what depends on it`;
}

function quote(text: string): string {
  return `'${text.replaceAll("'", `'\\''`)}'`;
}
