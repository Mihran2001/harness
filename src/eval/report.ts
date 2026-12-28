import { formatTime } from '../log.ts';
import {
  finishedRuns,
  sumSpending,
  type Entry,
  type FinishedRun,
  type Scope,
  type Spending,
} from './journal.ts';
import type { EvalTask } from './tasks.ts';

/** Shows the results per task and side, in Markdown. */
export function buildReport({ tasks, sides, rounds }: Scope, entries: Entry[]): string {
  const runs = finishedRuns(entries);
  const spending = sumSpending(tasks, entries);
  const total = tasks.length * sides.length * rounds;
  const rows = tasks.flatMap((task) =>
    sides.map((side) =>
      row(task.name, side, runs.filter((run) => run.task === task.name && run.side === side)),
    ),
  );
  const totals = sides.map((side) => row('**all**', side, runs.filter((run) => run.side === side)));

  const both = sides.length > 1;

  return `# Eval: ${both ? 'harness against one plain agent call' : sides.join('')}

${String(runs.length)} of ${String(total)} runs finished, ${String(spending.interrupted)} interrupted. Total cost: ${formatSpending(spending)}.

| Task | Side | Hidden tests | All checks | Average time | Average cost |
| --- | --- | --- | --- | --- | --- |
${[...rows, ...totals].join('\n')}
${describeReviews(tasks, runs)}
## How to read this

- "Hidden tests" is the pass rate. The agent finished by itself, and tests it never saw pass.
- "All checks" means that all of the project's own checks pass too. The harness always runs them${both ? ', and the plain call only if it chooses to' : ''}.
- Plans were approved automatically. In real use, you can correct a plan.
${both ? '- Both sides had the same model, request, tools, protected files and money limit.\n' : ''}- Times leave out the time that the computer slept.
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

/** Compares the versions before and after the review. Empty if no task uses the review. */
function describeReviews(tasks: EvalTask[], runs: FinishedRun[]): string {
  const reviewedTasks = tasks.filter(({ config }) => config.review === true);
  if (reviewedTasks.length === 0) return '';
  const rows = reviewedTasks.map(({ name }) =>
    reviewRow(name, runs.filter((run) => run.task === name && run.side === 'harness')),
  );
  const names = reviewedTasks.map(({ name }) => name);
  const all = runs.filter((run) => run.side === 'harness' && names.includes(run.task));
  return `
## Before the review and after it

| Task | Before | After | Fixed | Broken | Serious findings | Minor findings | Cost of the review |
| --- | --- | --- | --- | --- | --- | --- | --- |
${[...rows, reviewRow('**all**', all)].join('\n')}

Both versions come from the same runs and had the same hidden tests. Findings are averages per review. The cost is an average per run and includes the fixes.
`;
}

function reviewRow(task: string, runs: FinishedRun[]): string {
  const count = (test: (run: FinishedRun) => boolean) => runs.filter(test).length;
  // Without a review, there is only one version.
  const before = (run: FinishedRun) => run.review?.passedBefore ?? run.passed;
  const reviews = runs.flatMap(({ review }) => review ?? []);
  const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);
  const average = (values: number[]) =>
    values.length === 0 ? '–' : (sum(values) / values.length).toFixed(1);
  const cost = sum(reviews.map(({ costUsd }) => costUsd)) / runs.length;
  const cells =
    runs.length === 0
      ? Array<string>(7).fill('–')
      : [
          `${String(count(before))} of ${String(runs.length)}`,
          `${String(count((run) => run.passed))} of ${String(runs.length)}`,
          String(count((run) => !before(run) && run.passed)),
          String(count((run) => before(run) && !run.passed)),
          average(reviews.map(({ serious }) => serious)),
          average(reviews.map(({ minor }) => minor)),
          `$${cost.toFixed(2)}`,
        ];
  return `| ${[task, ...cells].join(' | ')} |`;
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
