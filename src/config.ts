import { readFileSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { messageOf } from './exit.ts';

export const CONFIG_FILE = 'harness.json';

const text = z.string().regex(/\S/, 'must not be blank');

/** Strict, because the names become part of permission rules. */
const scriptName = z.string().regex(/^\w[\w:.-]*$/, 'must be the name of an npm script');

/** At least two parts, and the last one has only letters, so that it is not an address. */
const hostName = z
  .string()
  .regex(/^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]+$/, 'must be a full host name in lower case');

export const configSchema = z.strictObject({
  setup: text,
  verify: z.strictObject({ quick: text, full: text }),
  protected: z.array(text),
  maxBudgetUsd: z.number().positive('must be greater than 0'),
  /** The npm scripts that the agent may run. All of them if this is missing. */
  scripts: z.array(scriptName).optional(),
  /** More hosts that "harness box" may connect to, besides Anthropic and the npm registry. */
  hosts: z.array(hostName).optional(),
  /** Lets a second agent review the result before the commit. Off by default. */
  review: z.boolean().optional(),
});

export type Config = z.infer<typeof configSchema>;

/** A problem with harness.json that the user can fix. The message is shown as is. */
export class ConfigError extends Error {}

const examples: Record<string, string> = {
  setup: '"setup": "npm ci"',
  verify: '"verify": { "quick": "npm run lint", "full": "npm test" }',
  'verify.quick': '"quick": "npm run lint"',
  'verify.full': '"full": "npm test"',
  protected: '"protected": [".env*"]',
  maxBudgetUsd: '"maxBudgetUsd": 5',
  scripts: '"scripts": ["lint", "test"]',
  hosts: '"hosts": ["fastdl.mongodb.org"]',
  review: '"review": true',
};

export function loadConfig(folder: string): Config {
  return parseConfig(readConfigFile(folder));
}

export function parseConfig(content: string): Config {
  const data = parseJson(content);
  if (typeOf(data) !== 'object') {
    throw new ConfigError(`${CONFIG_FILE} must contain a JSON object, got ${typeOf(data)}.`);
  }

  const result = configSchema.safeParse(data);
  if (!result.success) {
    const problems = result.error.issues.flatMap((issue) => describeIssue(issue, data));
    throw new ConfigError(
      [`${CONFIG_FILE} is invalid:`, ...problems.map((problem) => `  ${problem}`)].join('\n'),
    );
  }
  return result.data;
}

function readConfigFile(folder: string): string {
  try {
    return readFileSync(path.join(folder, CONFIG_FILE), 'utf8');
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      throw new ConfigError(
        `${CONFIG_FILE} was not found in ${folder}.\n` +
          'Run harness from your project folder, or copy templates/harness.json from my-harness there.',
      );
    }
    throw new ConfigError(`${CONFIG_FILE} could not be read: ${messageOf(error)}`);
  }
}

function parseJson(content: string): unknown {
  try {
    return JSON.parse(content);
  } catch (error) {
    throw new ConfigError(
      `${CONFIG_FILE} is not valid JSON: ${messageOf(error)}\n` +
        'Look for a missing or extra comma, quote or bracket.',
    );
  }
}

function describeIssue(issue: z.core.$ZodIssue, data: unknown): string[] {
  if (issue.code === 'unrecognized_keys') {
    return issue.keys.map(
      (key) =>
        `${fieldName([...issue.path, key])}: unknown field. Remove it or correct the spelling.`,
    );
  }

  const field = fieldName(issue.path);
  const example = examples[field] ?? examples[String(issue.path[0])] ?? '';
  if (issue.code !== 'invalid_type') {
    return [`${field}: ${issue.message}. For example: ${example}`];
  }

  const value = valueAt(data, issue.path);
  if (value === undefined) {
    return [`${field}: missing. Add it, for example: ${example}`];
  }
  return [`${field}: expected ${issue.expected}, got ${typeOf(value)}. For example: ${example}`];
}

function fieldName(keys: PropertyKey[]): string {
  return keys
    .map((key) => (typeof key === 'number' ? `[${String(key)}]` : `.${String(key)}`))
    .join('')
    .replace(/^\./, '');
}

function valueAt(data: unknown, keys: PropertyKey[]): unknown {
  return keys.reduce<unknown>(
    (value, key) => (value as Record<PropertyKey, unknown>)[key],
    data,
  );
}

function typeOf(value: unknown): string {
  if (value === null) return 'null';
  return Array.isArray(value) ? 'array' : typeof value;
}
