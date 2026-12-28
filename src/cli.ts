#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { createAgent } from './agent.ts';
import { askYesNo } from './ask.ts';
import { runBox } from './box.ts';
import { describeFailure, runCommand } from './command.ts';
import { ConfigError, loadConfig } from './config.ts';
import { checkTasks } from './eval/check.ts';
import { runEval } from './eval/run.ts';
import { EXIT, messageOf, StopError, type ExitCode } from './exit.ts';
import { initProject } from './init.ts';
import { requireIsolation } from './isolation.ts';
import { cleanRun, listRuns } from './runs.ts';
import { askApproval } from './steps/approve.ts';
import { requireRoot } from './steps/prepare.ts';
import { resumeTask, runTask, type Ui } from './workflow.ts';

const USAGE = `Usage: harness check [--quick]
       harness init
       harness run "<task>" [--quick] [--pr]
       harness box "<task>" | --check
       harness resume <run-id>
       harness list
       harness clean <run-id>
       harness eval <file> [--check | --continue]

Commands:
  init    create harness.json and CLAUDE.md in the current project
  check   run verify.full from harness.json in the current folder
  run     plan and implement a task on its own branch, then check and commit it
  box     do a task without questions, in a locked Docker container
  resume  continue a stopped or failed run after its last finished step
  list    show all runs of this project
  clean   remove the worktree of a run
  eval    compare the harness with one plain agent call on saved tasks

Options:
  --quick     with check: run verify.quick instead
              with run: skip the plan approval
  --pr        with run: push the branch and open a pull request
  --check     with eval: only test the tasks themselves, without a model
              with box: only run the project's checks in the container
  --continue  with eval: go on with the last unfinished eval
  --unattended  with run: never ask (works only in the container of "box")
  --version   show the version
  -h, --help  show this help`;

const HOME = path.join(homedir(), '.harness');

interface Flags {
  quick: boolean;
  pr: boolean;
  check: boolean;
  continue: boolean;
  unattended: boolean;
}

/** Aborted by Ctrl+C, and when the terminal closes or the system asks the harness to end. */
const stop = new AbortController();

async function main(args: string[]): Promise<ExitCode> {
  let parsed;
  try {
    parsed = parseArgs({
      args,
      allowPositionals: true,
      options: {
        quick: { type: 'boolean', default: false },
        pr: { type: 'boolean', default: false },
        check: { type: 'boolean', default: false },
        continue: { type: 'boolean', default: false },
        unattended: { type: 'boolean', default: false },
        version: { type: 'boolean', default: false },
        help: { type: 'boolean', short: 'h', default: false },
      },
    });
  } catch (error) {
    return usageError(messageOf(error));
  }

  const { values, positionals } = parsed;
  if (values.help) {
    console.log(USAGE);
    return EXIT.success;
  }

  if (values.version) {
    console.log(readVersion());
    return EXIT.success;
  }

  const [command, ...rest] = positionals;
  const folder = process.cwd();
  switch (command) {
    case 'init':
      return checkArguments(rest, 0, values, []) ?? init(folder);
    case 'check':
      return checkArguments(rest, 0, values, ['quick']) ?? check(folder, values.quick);
    case 'run': {
      const [task = ''] = rest;
      if (task.trim() === '') return usageError('No task given.');
      if (rest.length > 1) return usageError('Put the task in quotes.');
      return checkArguments(rest, 1, values, ['quick', 'pr', 'unattended']) ?? run(folder, task, values);
    }
    case 'box': {
      const [task = ''] = rest;
      if (rest.length > 1) return usageError('Put the task in quotes.');
      if (values.check === (task.trim() !== '')) {
        return usageError('Give box either a task or --check.');
      }
      return (
        checkArguments(rest, values.check ? 0 : 1, values, ['check']) ??
        box(folder, values.check ? null : task)
      );
    }
    case 'resume': {
      const [runId = ''] = rest;
      return checkArguments(rest, 1, values, []) ?? resume(folder, runId);
    }
    case 'list':
      return checkArguments(rest, 0, values, []) ?? list(folder);
    case 'clean': {
      const [runId = ''] = rest;
      return checkArguments(rest, 1, values, []) ?? clean(folder, runId);
    }
    case 'eval': {
      const [file] = rest;
      if (file === undefined) return usageError('No eval file given.');
      if (values.check && values.continue) return usageError('Use --check or --continue, not both.');
      return (
        checkArguments(rest, 1, values, ['check', 'continue']) ??
        evaluate(path.resolve(folder, file), values)
      );
    }
    case undefined:
      return usageError('No command given.');
    default:
      return usageError(`Unknown command: ${command}`);
  }
}

/** Reports wrong arguments and returns an exit code, or returns undefined if they are fine. */
function checkArguments(
  given: string[],
  expected: 0 | 1,
  flags: Flags,
  allowed: (keyof Flags)[],
): ExitCode | undefined {
  if (given.length < expected) return usageError('No run id given. See "harness list".');
  if (given.length > expected) {
    return usageError(`Unexpected argument: ${given.slice(expected).join(' ')}`);
  }
  for (const flag of ['quick', 'pr', 'check', 'continue', 'unattended'] as const) {
    if (flags[flag] && !allowed.includes(flag)) {
      return usageError(`--${flag} does not work with this command.`);
    }
  }
  return undefined;
}

function init(folder: string): ExitCode {
  initProject(requireRoot(folder), report);
  return EXIT.success;
}

async function check(folder: string, quick: boolean): Promise<ExitCode> {
  const config = loadConfig(folder);
  const name = quick ? 'verify.quick' : 'verify.full';
  const command = quick ? config.verify.quick : config.verify.full;

  report(`running ${name}: ${command}`);
  const result = await runCommand(command, folder, stop.signal);
  if (result.code === 0) {
    report(`${name} passed`);
    return EXIT.success;
  }
  report(`${name} ${describeFailure(result)}`);
  return EXIT.failed;
}

async function run(
  folder: string,
  task: string,
  { quick, pr, unattended }: Flags,
): Promise<ExitCode> {
  if (unattended) await requireIsolation();
  warnAboutKeys();
  return runTask({
    task,
    quick,
    pr,
    unattended,
    home: HOME,
    folder,
    agent: createAgent(),
    ui,
    signal: stop.signal,
  });
}

function box(folder: string, task: string | null): Promise<ExitCode> {
  return runBox({
    folder,
    task,
    signal: stop.signal,
    report,
    onOutput: (text) => process.stdout.write(text),
    onMessage: (text) => process.stderr.write(text),
  });
}

function resume(folder: string, runId: string): Promise<ExitCode> {
  warnAboutKeys();
  return resumeTask({ runId, folder, agent: createAgent(), ui, signal: stop.signal });
}

function list(folder: string): ExitCode {
  console.log(listRuns(requireRoot(folder)));
  return EXIT.success;
}

async function clean(folder: string, runId: string): Promise<ExitCode> {
  if (!(await cleanRun(requireRoot(folder), runId, ui.confirm))) {
    report('nothing was deleted');
    return EXIT.stopped;
  }
  report(`removed the worktree of run ${runId}`);
  return EXIT.success;
}

function evaluate(file: string, flags: Flags): Promise<ExitCode> {
  const { signal } = stop;
  if (flags.check) return checkTasks({ file, home: HOME, report, signal });
  warnAboutKeys();
  return runEval({ file, home: HOME, resume: flags.continue, agent: createAgent(), ui, signal });
}

const ui: Ui = {
  report,
  output: (text) => process.stdout.write(text),
  approve: (plan) => askApproval(plan, process.stdin, process.stderr, stop.signal),
  confirm: (question) => askYesNo(question, process.stdin, process.stderr, stop.signal),
};

function warnAboutKeys(): void {
  for (const name of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN']) {
    if (process.env[name]) {
      report(
        `warning: ${name} is set, so this run is billed to that key and not to your Claude plan. ` +
          `Run "unset ${name}" to use your plan.`,
      );
    }
  }
}

function readVersion(): string {
  const file = new URL('../package.json', import.meta.url);
  return (JSON.parse(readFileSync(file, 'utf8')) as { version: string }).version;
}

/** Harness messages go to stderr, so stdout holds only the project's own output and lists. */
function report(message: string): void {
  console.error(`harness: ${message}`);
}

function usageError(message: string): ExitCode {
  report(`${message}\n\n${USAGE}`);
  return EXIT.usage;
}

for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
  process.on(signal, () => {
    if (!stop.signal.aborted) report('stopping');
    stop.abort();
  });
}

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (error) {
  report(messageOf(error));
  if (error instanceof StopError) process.exitCode = error.exitCode;
  else process.exitCode = error instanceof ConfigError ? EXIT.usage : EXIT.failed;
}
