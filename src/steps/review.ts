import { z } from 'zod';
import { EXIT, StopError } from '../exit.ts';
import { renderPrompt } from '../prompts.ts';
import type { RunAgent } from '../workflow.ts';
import { PLAN_ACCESS, type Plan } from './plan.ts';

export const findingSchema = z.strictObject({
  severity: z.enum(['serious', 'minor']),
  file: z.string(),
  line: z.number().nullable(),
  reason: z.string().regex(/\S/),
});

const reviewSchema = z.strictObject({ findings: z.array(findingSchema) });

export type Finding = z.infer<typeof findingSchema>;

/** The version that was reviewed, saved in the run's folder. */
export const REVIEWED_PATCH = 'reviewed.patch';

const MAX_DIFF_LENGTH = 100_000;

export interface FinishedWork {
  task: string;
  plan: Plan;
  diff: string;
  /** The check command and the end of its output. */
  command: string;
  output: string;
}

/** Lets a new agent, which knows nothing about the first one's work, look for problems. */
export async function review(runAgent: RunAgent, work: FinishedWork): Promise<Finding[]> {
  const { task, plan, diff, command, output } = work;
  const answer = await runAgent({
    step: 'review',
    prompt: renderPrompt('review.md', {
      task,
      plan: JSON.stringify(plan, null, 2),
      diff: shorten(diff),
      command,
      output,
    }),
    ...PLAN_ACCESS,
    outputSchema: z.toJSONSchema(reviewSchema, { target: 'draft-7' }),
  });

  const result = reviewSchema.safeParse(answer);
  if (!result.success) {
    throw new StopError(
      `The agent returned an invalid review:\n${z.prettifyError(result.error)}`,
      EXIT.failed,
    );
  }
  return result.data.findings;
}

export function findSerious(findings: Finding[] | null): Finding[] {
  return (findings ?? []).filter(({ severity }) => severity === 'serious');
}

/** One line per finding, for example "src/a.ts:12: The list is never sorted". */
export function formatFinding({ file, line, reason }: Finding): string {
  return `${file}${line === null ? '' : `:${String(line)}`}: ${reason}`;
}

function shorten(diff: string): string {
  if (diff.length <= MAX_DIFF_LENGTH) return diff;
  return `${diff.slice(0, MAX_DIFF_LENGTH)}\n\n(The diff is too long to show in full. Read the changed files too.)`;
}
