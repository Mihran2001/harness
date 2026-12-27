import { runCapturedCommand } from '../command.ts';

export interface CheckResult {
  passed: boolean;
  code: number | null;
  /** The end of the command's output. */
  tail: string;
}

/** Runs the project's checks. Only their exit code decides if they passed. */
export async function check(
  command: string,
  worktree: string,
  onOutput: (text: string) => void,
  signal: AbortSignal,
): Promise<CheckResult> {
  const { code, tail } = await runCapturedCommand(command, worktree, onOutput, signal);
  return { passed: code === 0, code, tail };
}
