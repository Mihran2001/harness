#!/usr/bin/env node
import { homedir } from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { createAgent } from './agent.ts';
import { describeFailure, runCommand } from './command.ts';
import { ConfigError, loadConfig } from './config.ts';
import { EXIT, StopError, type ExitCode } from './exit.ts';
import { askApproval } from './steps/approve.ts';
import { runTask } from './workflow.ts';

const USAGE = `Usage: harness check [--quick]
       harness run "<task>"

Commands:
  check  run verify.full from harness.json in the current folder
  run    plan and implement a task on its own branch, then check and commit it

Options:
  --quick     with check: run verify.quick instead
  -h, --help  show this help`;

async function main(args: string[]): Promise<ExitCode> {
  let parsed;
  try {
    parsed = parseArgs({
      args,
      allowPositionals: true,
      options: {
        quick: { type: 'boolean', default: false },
        help: { type: 'boolean', short: 'h', default: false },
      },
    });
  } catch (error) {
    return usageError(error instanceof Error ? error.message : String(error));
  }

  const { values, positionals } = parsed;
  if (values.help) {
    console.log(USAGE);
    return EXIT.success;
  }

  const [command, ...rest] = positionals;
  switch (command) {
    case 'check':
      if (rest.length > 0) return usageError(`Unexpected argument: ${rest.join(' ')}`);
      return check(process.cwd(), values.quick);
    case 'run': {
      if (values.quick) return usageError('--quick works only with check.');
      const [task = '', ...extra] = rest;
      if (task.trim() === '') return usageError('No task given.');
      if (extra.length > 0) return usageError('Put the task in quotes.');
      return run(process.cwd(), task);
    }
    case undefined:
      return usageError('No command given.');
    default:
      return usageError(`Unknown command: ${command}`);
  }
}

async function check(folder: string, quick: boolean): Promise<ExitCode> {
  const config = loadConfig(folder);
  const name = quick ? 'verify.quick' : 'verify.full';
  const command = quick ? config.verify.quick : config.verify.full;

  report(`running ${name}: ${command}`);
  const result = await runCommand(command, folder);
  if (result.code === 0) {
    report(`${name} passed`);
    return EXIT.success;
  }
  report(`${name} ${describeFailure(result)}`);
  return EXIT.failed;
}

function run(folder: string, task: string): Promise<ExitCode> {
  for (const name of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN']) {
    if (process.env[name]) {
      report(
        `warning: ${name} is set, so this run is billed to that key and not to your Claude plan. ` +
          `Run "unset ${name}" to use your plan.`,
      );
    }
  }
  return runTask({
    task,
    folder,
    home: path.join(homedir(), '.harness'),
    agent: createAgent(),
    ui: {
      report,
      output: (text) => process.stdout.write(text),
      approve: (plan) => askApproval(plan, process.stdin, process.stderr),
    },
  });
}

/** Harness messages go to stderr, so stdout holds only the project's own output. */
function report(message: string): void {
  console.error(`harness: ${message}`);
}

function usageError(message: string): ExitCode {
  report(`${message}\n\n${USAGE}`);
  return EXIT.usage;
}

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (error) {
  report(error instanceof Error ? error.message : String(error));
  if (error instanceof StopError) process.exitCode = error.exitCode;
  else process.exitCode = error instanceof ConfigError ? EXIT.usage : EXIT.failed;
}
