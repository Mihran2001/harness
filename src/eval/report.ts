import { formatTime } from '../log.ts';
import {
  finishedRuns,
  ROUNDS,
  SIDES,
  sumSpending,
  type Entry,
  type FinishedRun,
  type Spending,
} from './journal.ts';
import type { EvalTask } from './tasks.ts';

/** Compares both sides per task, in Markdown. */
export function buildReport(tasks: EvalTask[], entries: Entry[]): string {
  const runs = finishedRuns(entries);
  const spending = sumSpending(tasks, entries);
  const total = tasks.length * SIDES.length * ROUNDS;
  const rows = tasks.flatMap((task) =>
    SIDES.map((side) =>
      row(task.name, side, runs.filter((run) => run.task === task.name && run.side === side)),
    ),
  );
  const totals = SIDES.map((side) => row('**all**', side, runs.filter((run) => run.side === side)));

  return `# Eval: harness against one plain agent call

${String(runs.length)} of ${String(total)} runs finished, ${String(spending.interrupted)} interrupted. Total cost: ${formatSpending(spending)}.

| Task | Side | Hidden tests | All checks | Average time | Average cost |
| --- | --- | --- | --- | --- | --- |
${[...rows, ...totals].join('\n')}

## How to read this

- "Hidden tests" is the pass rate. The agent finished by itself, and tests it never saw pass.
- "All checks" means that all of the project's own checks pass too. The harness always runs them, and the plain call only if it chooses to.
- Plans were approved automatically. In real use, you can correct a plan.
- Both sides had the same model, request, tools, protected files and money limit.
- Costs are estimates. Interrupted runs were repeated. Their cost is only in the total.
${describeVariety(tasks)}
## Runs

${runs.map(describeRun).join('\n') || 'None yet.'}
`;
}

function row(task: string, side: string, runs: FinishedRun[]): string {
  const count = (test: (run: FinishedRun) => boolean) =>
    `${String(runs.filter(test).length)} of ${String(runs.length)}`;
  const average = (value: (run: FinishedRun) => number) =>
    runs.reduce((sum, run) => sum + value(run), 0) / runs.length;
  const cells =
    runs.length === 0
      ? ['–', '–', '–', '–']
      : [
          count((run) => run.passed),
          count((run) => run.checksPassed),
          formatTime(average((run) => run.durationMs)),
          `$${average((run) => run.costUsd).toFixed(2)}`,
        ];
  return `| ${[task, side, ...cells].join(' | ')} |`;
}

function describeRun(run: FinishedRun): string {
  const result = run.passed ? 'passed' : `failed: ${run.reason.replace(/\s+/g, ' ').slice(0, 200)}`;
  const name = `${run.task}, ${run.side}, round ${String(run.round)}`;
  return `- [${name}](${run.folder}): ${result}`;
}

/** Warns if most tasks come from one project. */
function describeVariety(tasks: EvalTask[]): string {
  const counts = tasks.map(
    ({ repository }) => tasks.filter((other) => other.repository === repository).length,
  );
  const most = Math.max(...counts);
  if (tasks.length === 1 || most <= tasks.length / 2) return '';
  return `- ${String(most)} of ${String(tasks.length)} tasks come from one project, so this says less about other projects.\n`;
}

export function formatSpending({ costUsd, known }: Spending): string {
  const amount = `$${costUsd.toFixed(2)}`;
  return known
    ? `about ${amount} (estimate)`
    : `at most ${amount} (estimate, runs with an unknown cost count with their full limit)`;
}
