import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { EXIT, messageOf, stoppedByUser, type ExitCode } from '../exit.ts';
import { openOutputLog } from '../log.ts';
import { check } from '../steps/check.ts';
import { createRunId, setUp } from '../steps/prepare.ts';
import { addHiddenTests, makeCopy, removeFolder } from './copy.ts';
import { loadTasks, type EvalTask } from './tasks.ts';

interface CheckOptions {
  file: string;
  home: string;
  report: (message: string) => void;
  signal: AbortSignal;
}

/** Shows that the tasks are fair, without using a model. */
export async function checkTasks({ file, home, report, signal }: CheckOptions): Promise<ExitCode> {
  const { tasks } = loadTasks(file);
  const id = `check-${createRunId()}`;
  const folder = path.join(home, 'evals', id);
  const work = path.join(home, 'evals', 'work', id);
  let allFine = true;
  for (const task of tasks) {
    const logs = path.join(folder, task.name);
    mkdirSync(logs, { recursive: true });
    let problem: string | undefined;
    try {
      problem = await findProblem(task, logs, work, signal);
    } catch (error) {
      problem = messageOf(error);
    } finally {
      removeFolder(work);
    }
    if (signal.aborted) throw stoppedByUser();
    report(`${task.name}: ${problem ?? 'ok'}`);
    if (problem !== undefined) allFine = false;
  }
  report(`logs: ${folder}`);
  return allFine ? EXIT.success : EXIT.failed;
}

async function findProblem(
  task: EvalTask,
  logs: string,
  work: string,
  signal: AbortSignal,
): Promise<string | undefined> {
  const { setup, verify } = task.config;
  const passes = async (command: string, folder: string, log: string) =>
    (await check(command, folder, openOutputLog(logs, log).write, signal)).passed;

  const start = path.join(work, 'start');
  makeCopy(task, task.start, start);
  await setUp(setup, start, openOutputLog(logs, 'start-setup').write, signal);
  if (!(await passes(verify.full, start, 'start-checks'))) {
    return "the project's checks fail at the starting commit";
  }
  addHiddenTests(task, start);
  if (await passes(task.prove, start, 'start-hidden-tests')) {
    return 'the hidden tests already pass at the starting commit';
  }

  const fixed = path.join(work, 'fixed');
  makeCopy(task, task.solution, fixed);
  await setUp(setup, fixed, openOutputLog(logs, 'fixed-setup').write, signal);
  if (!(await passes(task.prove, fixed, 'fixed-hidden-tests'))) {
    return 'the hidden tests fail with the real fix';
  }
  if (!(await passes(verify.full, fixed, 'fixed-checks'))) {
    return "the project's checks fail with the real fix";
  }
  return undefined;
}
