import { spawn } from 'node:child_process';
import { stoppedByUser } from './exit.ts';

export interface CommandResult {
  /** The command's exit code, or null if a signal stopped it. */
  code: number | null;
  signal: NodeJS.Signals | null;
}

/**
 * Runs a shell command in a folder. Its output goes straight to the terminal.
 * Fails with a StopError if the user stops it.
 */
export function runCommand(
  command: string,
  folder: string,
  signal: AbortSignal,
): Promise<CommandResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, { cwd: folder, shell: true, stdio: 'inherit' });
    // The terminal sends Ctrl+C to the command as well. This covers other ways to stop.
    const stop = () => child.kill();
    signal.addEventListener('abort', stop);
    child.on('error', reject);
    child.on('close', (code, killedBy) => {
      signal.removeEventListener('abort', stop);
      if (signal.aborted) reject(stoppedByUser());
      else resolve({ code, signal: killedBy });
    });
  });
}

const TAIL_LENGTH = 10_000;
const KILL_AFTER_MS = 5000;

/**
 * Runs a shell command, passes its output on while it runs and also returns the end of it.
 * The command gets no input, so it cannot wait for the user.
 * If the user stops it, all its child processes end too and it fails with a StopError.
 */
export function runCapturedCommand(
  command: string,
  folder: string,
  onOutput: (text: string) => void,
  signal: AbortSignal,
): Promise<CommandResult & { tail: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, {
      cwd: folder,
      shell: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      // Gives the command its own process group, so that all of it can be stopped.
      detached: true,
    });
    let killTimer: NodeJS.Timeout | undefined;
    const stop = () => {
      killGroup(child.pid, 'SIGTERM');
      killTimer = setTimeout(() => {
        killGroup(child.pid, 'SIGKILL');
      }, KILL_AFTER_MS);
    };
    signal.addEventListener('abort', stop);
    if (signal.aborted) stop();
    let tail = '';
    for (const stream of [child.stdout, child.stderr]) {
      stream.setEncoding('utf8');
      stream.on('data', (text: string) => {
        tail = (tail + text).slice(-TAIL_LENGTH);
        onOutput(text);
      });
    }
    child.on('error', reject);
    child.on('close', (code, killedBy) => {
      signal.removeEventListener('abort', stop);
      clearTimeout(killTimer);
      if (signal.aborted) reject(stoppedByUser());
      else resolve({ code, signal: killedBy, tail });
    });
  });
}

function killGroup(pid: number | undefined, signal: NodeJS.Signals): void {
  if (pid === undefined) return;
  try {
    process.kill(-pid, signal);
  } catch {
    // The group has already ended.
  }
}

/** Describes how a command that did not pass ended. */
export function describeFailure({ code, signal }: CommandResult): string {
  return signal === null ? `failed with exit code ${String(code)}` : `was stopped by ${signal}`;
}
