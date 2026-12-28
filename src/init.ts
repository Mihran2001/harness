import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { CONFIG_FILE, ConfigError, parseConfig, type Config } from './config.ts';

const RULES_FILE = 'CLAUDE.md';

/** Checks that only read or test the code. The first ones are fast. */
const QUICK_CHECKS = ['lint', 'typecheck'];
const CHECKS = [...QUICK_CHECKS, 'test'];
/** Other scripts are left out, because they could change data or publish something. */
const SAFE_SCRIPTS = [...CHECKS, 'verify'];

const packageSchema = z.object({
  name: z.string().optional(),
  scripts: z.record(z.string(), z.string()).optional(),
});

/** Creates harness.json and CLAUDE.md from the templates. Existing files stay as they are. */
export function initProject(folder: string, report: (message: string) => void): void {
  const { name = path.basename(folder), scripts = {} } = readPackage(folder);
  const has = (script: string) =>
    script in scripts && !scripts[script]?.includes('no test specified');
  const checks = CHECKS.filter(has);

  const example = parseConfig(readTemplate(CONFIG_FILE));
  const config = checks.length === 0 ? example : { ...example, ...chooseCommands(folder, has) };
  const createdConfig = create(folder, CONFIG_FILE, `${JSON.stringify(config, null, 2)}\n`, report);
  if (createdConfig) {
    const allowed = config.scripts ?? [];
    const others = Object.keys(scripts).filter((script) => !allowed.includes(script));
    if (others.length > 0) {
      report(`The agent may not run: ${others.join(', ')}. To allow one, add it to "scripts".`);
    }
    if (checks.length === 0) {
      report(`No lint, typecheck or test script was found, so edit the commands in ${CONFIG_FILE}.`);
    }
  }

  const commands = checks.length === 0 ? ['npm test'] : checks.map((script) => `npm run ${script}`);
  const values: Record<string, string> = {
    name,
    commands: commands.map((command) => `- \`${command}\``).join('\n'),
  };
  const rules = readTemplate(RULES_FILE).replace(/\{\{(\w+)\}\}/g, (_, key: string) => values[key] ?? '');
  const createdRules = create(folder, RULES_FILE, rules, report);
  if (createdConfig || createdRules) {
    report('Read and complete the new files, try "harness check", then commit them.');
  }
}

function chooseCommands(folder: string, has: (script: string) => boolean): Partial<Config> {
  const join = (names: string[]) => names.map((name) => `npm run ${name}`).join(' && ');
  const checks = CHECKS.filter(has);
  const quick = QUICK_CHECKS.filter(has);
  const usesPnpm = existsSync(path.join(folder, 'pnpm-lock.yaml'));
  return {
    setup: usesPnpm ? 'pnpm install --frozen-lockfile' : 'npm ci',
    verify: { quick: join(quick.length > 0 ? quick : checks), full: join(checks) },
    scripts: SAFE_SCRIPTS.filter(has),
  };
}

function readPackage(folder: string): z.infer<typeof packageSchema> {
  const file = path.join(folder, 'package.json');
  if (!existsSync(file)) return {};
  try {
    return packageSchema.parse(JSON.parse(readFileSync(file, 'utf8')));
  } catch {
    throw new ConfigError('package.json could not be read. Correct it, then try again.');
  }
}

function readTemplate(file: string): string {
  return readFileSync(new URL(`../templates/${file}`, import.meta.url), 'utf8');
}

/** Creates a file and returns true, or returns false if something with this name exists. */
function create(
  folder: string,
  file: string,
  content: string,
  report: (message: string) => void,
): boolean {
  try {
    // "wx" fails if the file exists, also if it is a link that leads nowhere.
    writeFileSync(path.join(folder, file), content, { flag: 'wx' });
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) throw error;
    report(`${file} already exists and was not changed`);
    return false;
  }
  report(`created ${file}`);
  return true;
}
