#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { runCommand } from './command.ts';
import { ConfigError, loadConfig } from './config.ts';

const EXIT = { success: 0, failed: 1, usage: 2 } as const;

const USAGE = `Usage: harness check [--quick]

Runs verify.full from harness.json in the current folder.

Options:
  --quick     run verify.quick instead
  -h, --help  show this help`;

async function main(args: string[]): Promise<number> {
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

  const [command, ...extra] = positionals;
  if (command === undefined) return usageError('No command given.');
  if (command !== 'check') return usageError(`Unknown command: ${command}`);
  if (extra.length > 0) return usageError(`Unexpected argument: ${extra.join(' ')}`);
  return check(process.cwd(), values.quick);
}

async function check(folder: string, quick: boolean): Promise<number> {
  const config = loadConfig(folder);
  const name = quick ? 'verify.quick' : 'verify.full';
  const command = quick ? config.verify.quick : config.verify.full;

  report(`running ${name}: ${command}`);
  const { code, signal } = await runCommand(command, folder);
  if (code === 0) {
    report(`${name} passed`);
    return EXIT.success;
  }
  report(
    signal === null
      ? `${name} failed with exit code ${String(code)}`
      : `${name} was stopped by ${signal}`,
  );
  return EXIT.failed;
}

/** Harness messages go to stderr, so stdout holds only the project's own output. */
function report(message: string): void {
  console.error(`harness: ${message}`);
}

function usageError(message: string): number {
  report(`${message}\n\n${USAGE}`);
  return EXIT.usage;
}

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (error) {
  report(error instanceof Error ? error.message : String(error));
  process.exitCode = error instanceof ConfigError ? EXIT.usage : EXIT.failed;
}
