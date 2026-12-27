import { spawn } from 'node:child_process';

export interface CommandResult {
  /** The command's exit code, or null if a signal stopped it. */
  code: number | null;
  signal: NodeJS.Signals | null;
}

/** Runs a shell command in a folder. Its output goes straight to the terminal. */
export function runCommand(command: string, folder: string): Promise<CommandResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, { cwd: folder, shell: true, stdio: 'inherit' });
    child.on('error', reject);
    child.on('close', (code, signal) => {
      resolve({ code, signal });
    });
  });
}
