import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { SIDES, type EvalFile, type EvalTask } from './tasks.ts';

/** Which runs an eval has. */
export type Scope = Pick<EvalFile, 'tasks' | 'sides' | 'rounds'>;

const keySchema = z.strictObject({
  task: z.string(),
  side: z.enum(SIDES),
  round: z.number(),
  /** The run's log folder, relative to the eval's folder. */
  folder: z.string(),
});

const entrySchema = z.discriminatedUnion('event', [
  keySchema.extend({ event: z.literal('started') }),
  keySchema.extend({
    event: z.literal('finished'),
    /** The agent finished by itself and the hidden tests pass. */
    passed: z.boolean(),
    /** All of the project's checks pass, including the hidden tests. */
    checksPassed: z.boolean(),
    /** Setup and the agent's work, without the final tests. */
    durationMs: z.number(),
    costUsd: z.number(),
    reason: z.string(),
    /** Only if the harness reviewed the result. */
    review: z
      .strictObject({
        /** The hidden tests pass with the version before the review. */
        passedBefore: z.boolean(),
        serious: z.number(),
        minor: z.number(),
        /** Cost of the review and everything after it. */
        costUsd: z.number(),
      })
      .optional(),
  }),
  keySchema.extend({
    event: z.literal('interrupted'),
    /** The full limit if the real cost is unknown. */
    costUsd: z.number(),
    costKnown: z.boolean(),
    reason: z.string(),
  }),
]);

export type RunKey = z.infer<typeof keySchema>;
export type Entry = z.infer<typeof entrySchema>;
export type FinishedRun = Extract<Entry, { event: 'finished' }>;

/** One eval on disk: its tasks in eval.json and one line per event in runs.jsonl. */
export interface Journal {
  folder: string;
  entries: Entry[];
}

export function createJournal(folder: string, tasks: EvalTask[]): Journal {
  mkdirSync(folder, { recursive: true });
  writeFileSync(path.join(folder, 'eval.json'), `${JSON.stringify(tasks, null, 2)}\n`);
  return { folder, entries: [] };
}

export function addEntry(journal: Journal, entry: Entry): void {
  journal.entries.push(entry);
  appendFileSync(path.join(journal.folder, 'runs.jsonl'), `${JSON.stringify(entry)}\n`);
}

/** Finds the newest eval of exactly these tasks that still has runs left. */
export function findUnfinished(evals: string, scope: Scope): Journal | undefined {
  const ids = existsSync(evals) ? readdirSync(evals).sort().reverse() : [];
  for (const id of ids) {
    const folder = path.join(evals, id);
    const saved = path.join(folder, 'eval.json');
    if (!existsSync(saved)) continue;
    if (!isDeepStrictEqual(JSON.parse(readFileSync(saved, 'utf8')), scope.tasks)) continue;
    const journal = { folder, entries: readEntries(path.join(folder, 'runs.jsonl')) };
    if (remainingRuns(scope, journal.entries).length > 0) return journal;
  }
  return undefined;
}

function readEntries(file: string): Entry[] {
  if (!existsSync(file)) return [];
  const lines = readFileSync(file, 'utf8').split('\n').filter(Boolean);
  return lines.map((line) => entrySchema.parse(JSON.parse(line)));
}

export function finishedRuns(entries: Entry[]): FinishedRun[] {
  return entries.filter((entry) => entry.event === 'finished');
}

/** Lists the runs to do, round by round, so that an early stop leaves both sides comparable. */
export function remainingRuns(
  { tasks, sides, rounds: count }: Scope,
  entries: Entry[],
): { task: EvalTask; side: RunKey['side']; round: number }[] {
  const done = new Set(finishedRuns(entries).map(keyOf));
  const rounds = Array.from({ length: count }, (_, index) => index + 1);
  return rounds
    .flatMap((round) => tasks.flatMap((task) => sides.map((side) => ({ task, side, round }))))
    .filter(({ task, side, round }) => !done.has(keyOf({ task: task.name, side, round })));
}

function keyOf({ task, side, round }: Pick<RunKey, 'task' | 'side' | 'round'>): string {
  return `${task}-${side}-${String(round)}`;
}

/** Returns a log folder name that no earlier try of this run has used. */
export function nextFolder(
  { entries }: Journal,
  key: Pick<RunKey, 'task' | 'side' | 'round'>,
): string {
  const tries = entries.filter(
    (entry) => entry.event === 'started' && keyOf(entry) === keyOf(key),
  ).length;
  return `runs/${keyOf(key)}${tries === 0 ? '' : `-try-${String(tries + 1)}`}`;
}

export interface Spending {
  /** Runs whose real cost is unknown count with their full limit. */
  costUsd: number;
  known: boolean;
  /** Runs that did not finish because of a crash, a stop or a technical problem. */
  interrupted: number;
}

export function sumSpending(tasks: EvalTask[], entries: Entry[]): Spending {
  const total: Spending = { costUsd: 0, known: true, interrupted: 0 };
  for (const [index, entry] of entries.entries()) {
    if (entry.event === 'finished') {
      total.costUsd += entry.costUsd;
    } else if (entry.event === 'interrupted') {
      total.costUsd += entry.costUsd;
      total.known &&= entry.costKnown;
      total.interrupted += 1;
    } else if (entries[index + 1]?.folder !== entry.folder) {
      // The eval crashed during this run, so nobody knows what it cost.
      total.costUsd += limitOf(tasks, entry.task);
      total.known = false;
      total.interrupted += 1;
    }
  }
  return total;
}

function limitOf(tasks: EvalTask[], name: string): number {
  return tasks.find((task) => task.name === name)?.config.maxBudgetUsd ?? 0;
}
