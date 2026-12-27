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
): Promise<CheckResult> {
  const { code, tail } = await runCapturedCommand(command, worktree, onOutput);
  return { passed: code === 0, code, tail };
}
