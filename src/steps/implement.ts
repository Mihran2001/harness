import { renderPrompt } from '../prompts.ts';
import type { RunAgent } from '../workflow.ts';
import type { Plan } from './plan.ts';

export const IMPLEMENT_ACCESS = {
  tools: ['Read', 'Glob', 'Grep', 'Edit', 'Write', 'Bash'],
  // Edit rules also cover Write. A bare "Edit" would allow changes outside the worktree.
  allowedTools: ['Read(./**)', 'Edit(./**)', 'Bash(npm run *)'],
  maxTurns: 60,
};

/** Lets the agent change the code. A failed check's output is passed on to the next attempt. */
export async function implement(
  runAgent: RunAgent,
  task: string,
  plan: Plan,
  protectedFiles: string[],
  failedOutput: string | null,
): Promise<void> {
  await runAgent({
    step: 'implement',
    prompt: renderPrompt('implement.md', {
      task,
      plan: JSON.stringify(plan, null, 2),
      protected: protectedFiles.join('\n'),
      failure: failedOutput === null ? '' : describeFailedCheck(failedOutput),
    }),
    ...IMPLEMENT_ACCESS,
  });
}

function describeFailedCheck(output: string): string {
  return `
An earlier attempt is already in the folder, but the project's checks failed. Find the cause and fix it.
This is the end of the output:

<check_output>
${output}
</check_output>`;
}
