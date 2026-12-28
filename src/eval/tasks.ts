import { readFileSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { ConfigError, configSchema } from '../config.ts';
import { messageOf } from '../exit.ts';
import { hasCommit, readCommittedFile } from '../git.ts';

export const SIDES = ['harness', 'plain'] as const;

const text = z.string().regex(/\S/, 'must not be blank');
const commit = z.string().regex(/^[0-9a-f]{7,40}$/, 'must be a commit id');

const taskSchema = z.strictObject({
  /** Used in the report and as a folder name. */
  name: z.string().regex(/^[a-z0-9-]+$/, 'name may contain only a-z, 0-9 and "-"'),
  repository: z.string().refine((folder) => path.isAbsolute(folder), 'must be an absolute path'),
  /** The commit that the agent starts from. */
  start: commit,
  request: text,
  /** The commit with the real fix. The hidden tests come from it. */
  solution: commit,
  /** Test files that the agent never sees. */
  tests: z.array(z.string().refine(isInside, 'tests must be paths inside the repository')).min(1),
  /** Command that runs only the hidden tests. */
  prove: text,
  /** Same fields as harness.json. The money limit is for one run. */
  config: configSchema,
});

const fileSchema = z.strictObject({
  /** Money limit for the whole eval. */
  maxBudgetUsd: z.number().positive('must be greater than 0'),
  /** What to compare. Both by default. */
  sides: z
    .array(z.enum(SIDES))
    .min(1)
    .refine((sides) => new Set(sides).size === sides.length, 'sides must not repeat')
    .default([...SIDES]),
  /** How often each side does each task. More can be added later with --continue. */
  rounds: z.number().int().min(1).default(3),
  tasks: z.array(taskSchema).min(1),
});

export type EvalTask = z.infer<typeof taskSchema>;
export type EvalFile = z.infer<typeof fileSchema>;

export function loadTasks(file: string): EvalFile {
  let data: unknown;
  try {
    data = JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    throw new ConfigError(`${file} could not be read: ${messageOf(error)}`);
  }
  const result = fileSchema.safeParse(data);
  if (!result.success) {
    throw new ConfigError(`${file} is invalid:\n${z.prettifyError(result.error)}`);
  }

  const problems = result.data.tasks.flatMap((task, index, tasks) => [
    ...(tasks.findIndex(({ name }) => name === task.name) < index
      ? [`${task.name}: the name is used twice`]
      : []),
    ...findGitProblems(task).map((problem) => `${task.name}: ${problem}`),
  ]);
  if (problems.length > 0) {
    throw new ConfigError(`${file} is invalid:\n${problems.join('\n')}`);
  }
  return result.data;
}

function findGitProblems({ repository, start, solution, tests }: EvalTask): string[] {
  const missing = [start, solution].filter((id) => !hasCommit(repository, id));
  if (missing.length > 0) {
    return missing.map((id) => `there is no commit ${id} in ${repository}`);
  }
  return tests
    .filter((test) => readCommittedFile(repository, solution, test) === undefined)
    .map((test) => `${test} is not in commit ${solution}`);
}

function isInside(file: string): boolean {
  const normal = path.normalize(file);
  return normal !== '.' && !path.isAbsolute(normal) && normal.split(path.sep)[0] !== '..';
}
