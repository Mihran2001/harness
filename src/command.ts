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

const TAIL_LENGTH = 10_000;

/**
 * Runs a shell command, passes its output on while it runs and also returns the end of it.
 * The command gets no input, so it cannot wait for the user.
 */
export function runCapturedCommand(
  command: string,
  folder: string,
  onOutput: (text: string) => void,
): Promise<CommandResult & { tail: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, {
      cwd: folder,
      shell: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let tail = '';
    for (const stream of [child.stdout, child.stderr]) {
      stream.setEncoding('utf8');
      stream.on('data', (text: string) => {
        tail = (tail + text).slice(-TAIL_LENGTH);
        onOutput(text);
      });
    }
    child.on('error', reject);
    child.on('close', (code, signal) => {
      resolve({ code, signal, tail });
    });
  });
}

/** Describes how a command that did not pass ended. */
export function describeFailure({ code, signal }: CommandResult): string {
  return signal === null ? `failed with exit code ${String(code)}` : `was stopped by ${signal}`;
}
