import { z } from 'zod';
import { EXIT, StopError } from '../exit.ts';
import { renderPrompt } from '../prompts.ts';
import type { RunAgent } from '../workflow.ts';

const text = z.string().regex(/\S/);

export const planSchema = z.strictObject({
  summary: text,
  steps: z.array(text).min(1),
  files: z.array(text),
  acceptanceChecks: z.array(text).min(1),
  risks: z.array(text),
  questions: z.array(text),
});

export const PLAN_TURNS = 30;

export type Plan = z.infer<typeof planSchema>;

export interface PlanFeedback {
  plan: Plan;
  feedback: string;
}

/** Asks for a plan, or for a new one that takes the user's feedback into account. */
export async function makePlan(
  runAgent: RunAgent,
  task: string,
  protectedFiles: string[],
  previous?: PlanFeedback,
): Promise<Plan> {
  const output = await runAgent({
    step: 'plan',
    prompt: renderPrompt('plan.md', {
      task,
      protected: protectedFiles.join('\n'),
      previous: previous ? describePrevious(previous) : '',
    }),
    tools: ['Read', 'Glob', 'Grep'],
    // Read rules also cover Glob and Grep. "./" keeps them inside the worktree.
    allowedTools: ['Read(./**)'],
    maxTurns: PLAN_TURNS,
    // The SDK accepts only draft-07 schemas.
    outputSchema: z.toJSONSchema(planSchema, { target: 'draft-7' }),
  });

  const result = planSchema.safeParse(output);
  if (!result.success) {
    throw new StopError(
      `The agent returned an invalid plan:\n${z.prettifyError(result.error)}`,
      EXIT.failed,
    );
  }
  return result.data;
}

function describePrevious({ plan, feedback }: PlanFeedback): string {
  return `
The user did not approve the previous plan. Make a new plan that follows their feedback.

<previous_plan>
${JSON.stringify(plan, null, 2)}
</previous_plan>

<feedback>
${feedback}
</feedback>`;
}
