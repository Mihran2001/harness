import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import type { RunState } from './state.ts';

export type LogEvent = (event: string, data?: Record<string, unknown>) => void;

/** Returns a function that adds one line per event to events.jsonl. */
export function openLog(folder: string): LogEvent {
  mkdirSync(folder, { recursive: true });
  const file = path.join(folder, 'events.jsonl');
  return (event, data = {}) => {
    appendFileSync(file, `${JSON.stringify({ time: new Date().toISOString(), event, ...data })}\n`);
  };
}

const TAIL_LENGTH = 10_000;
const SHOWN_LINES = 40;

/** Saves a command's full output and remembers the end of it. */
export interface OutputLog {
  file: string;
  write: (text: string) => void;
  /** The end of the output, for the agent. */
  tail: () => string;
  /** The last lines of the output, for the screen. */
  lastLines: () => string;
}

/** Adds to an existing file, so that a repeated step keeps its earlier output. */
export function openOutputLog(folder: string, name: string): OutputLog {
  const file = path.join(folder, `${name}.log`);
  // Also creates the file for a command without output.
  appendFileSync(file, '');
  let tail = '';
  return {
    file,
    write: (text) => {
      appendFileSync(file, text);
      tail = (tail + text).slice(-TAIL_LENGTH);
    },
    tail: () => tail,
    lastLines: () => `${tail.trimEnd().split('\n').slice(-SHOWN_LINES).join('\n')}\n`,
  };
}

/** Reads the end of an output that was saved earlier. */
export function readSavedTail(folder: string, name: string): string {
  return readFileSync(path.join(folder, `${name}.log`), 'utf8').slice(-TAIL_LENGTH);
}

type Costs = Pick<RunState, 'costUsd' | 'unknownCosts'>;

export function formatCost({ costUsd, unknownCosts }: Costs): string {
  const known = `$${costUsd.toFixed(2)}`;
  return unknownCosts === 0
    ? `about ${known} (estimate)`
    : `at least ${known} (estimate, the cost of ${String(unknownCosts)} agent step(s) is unknown)`;
}

export function formatTime(milliseconds: number): string {
  const seconds = Math.round(milliseconds / 1000);
  const minutes = Math.floor(seconds / 60);
  return minutes === 0 ? `${String(seconds)}s` : `${String(minutes)}m ${String(seconds % 60)}s`;
}
