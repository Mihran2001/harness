import { renderPrompt } from '../prompts.ts';
import type { RunAgent } from '../workflow.ts';
import type { Plan } from './plan.ts';
import { formatFinding, type Finding } from './review.ts';

export const IMPLEMENT_ACCESS = {
  tools: ['Read', 'Glob', 'Grep', 'Edit', 'Write', 'Bash'],
  // Edit rules also cover Write. A bare "Edit" would allow changes outside the worktree.
  allowedTools: ['Read(./**)', 'Edit(./**)', 'Bash(npm run *)'],
  maxTurns: 60,
};

export interface Assignment {
  task: string;
  plan: Plan;
  protectedFiles: string[];
  /** The end of the last failed check's output. */
  failedOutput: string | null;
  /** Problems that the review found in the previous version. */
  findings: Finding[];
}

/** Lets the agent change the code, or fix what a check or the review found. */
export async function implement(
  runAgent: RunAgent,
  { task, plan, protectedFiles, failedOutput, findings }: Assignment,
): Promise<void> {
  await runAgent({
    step: 'implement',
    prompt: renderPrompt('implement.md', {
      task,
      plan: JSON.stringify(plan, null, 2),
      protected: protectedFiles.join('\n'),
      findings: findings.length === 0 ? '' : describeFindings(findings),
      failure: failedOutput === null ? '' : describeFailedCheck(failedOutput),
    }),
    ...IMPLEMENT_ACCESS,
  });
}

function describeFindings(findings: Finding[]): string {
  return `
The plan is already done in the folder, and the checks passed. Then a reviewer reported the problems below. Look at each one in the code. Fix those that are real, and leave the code as it is where the reviewer is wrong.

<review>
${findings.map((finding) => `- ${formatFinding(finding)}`).join('\n')}
</review>`;
}

function describeFailedCheck(output: string): string {
  return `
An earlier attempt is already in the folder, but the project's checks failed. Find the cause and fix it.
This is the end of the output:

<check_output>
${output}
</check_output>`;
}
