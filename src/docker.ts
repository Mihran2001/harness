import { spawn, spawnSync } from 'node:child_process';
import { EXIT, StopError } from './exit.ts';

const MAX_OUTPUT = 200 * 1024 * 1024;

/** Runs a short docker command and returns its output. Throws with docker's message if it fails. */
export function docker(args: string[], input?: Buffer): Buffer {
  const { error, status, stdout, stderr } = spawnSync('docker', args, {
    maxBuffer: MAX_OUTPUT,
    ...(input && { input }),
  });
  if (error) throw error;
  if (status !== 0) throw new Error(`docker ${args[0] ?? ''} failed: ${stderr.toString().trim()}`);
  return stdout;
}

export interface Listener {
  onOutput: (text: string) => void;
  onMessage: (text: string) => void;
}

/** Runs a long docker command and passes its output on. Returns its exit code. */
export function streamDocker(args: string[], { onOutput, onMessage }: Listener): Promise<number> {
  return new Promise((resolve, reject) => {
    // In its own process group, so that Ctrl+C reaches only the harness, which then cleans up.
    const child = spawn('docker', args, { stdio: ['ignore', 'pipe', 'pipe'], detached: true });
    child.stdout.setEncoding('utf8').on('data', onOutput);
    child.stderr.setEncoding('utf8').on('data', onMessage);
    child.on('error', reject);
    child.on('close', (code) => {
      resolve(code ?? 1);
    });
  });
}

export function requireDocker(): void {
  const { error, status } = spawnSync('docker', ['info'], { stdio: 'ignore' });
  if (error) throw new StopError('Docker is not installed. harness box needs it.', EXIT.usage);
  if (status !== 0) throw new StopError('Docker is not running. Start it, then try again.', EXIT.usage);
}
