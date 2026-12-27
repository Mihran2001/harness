import { appendFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';

export type LogEvent = (event: string, data?: Record<string, unknown>) => void;

/** Returns a function that adds one line per event to events.jsonl. */
export function openLog(folder: string): LogEvent {
  mkdirSync(folder, { recursive: true });
  const file = path.join(folder, 'events.jsonl');
  return (event, data = {}) => {
    appendFileSync(file, `${JSON.stringify({ time: new Date().toISOString(), event, ...data })}\n`);
  };
}

export function formatCost(costUsd: number | null): string {
  return costUsd === null ? 'unknown' : `about $${costUsd.toFixed(2)} (estimate)`;
}

export function formatTime(milliseconds: number): string {
  const seconds = Math.round(milliseconds / 1000);
  const minutes = Math.floor(seconds / 60);
  return minutes === 0 ? `${String(seconds)}s` : `${String(minutes)}m ${String(seconds % 60)}s`;
}
