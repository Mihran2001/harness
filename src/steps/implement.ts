import type { Config } from '../config.ts';
import { renderPrompt } from '../prompts.ts';
import type { RunAgent } from '../workflow.ts';
import type { Plan } from './plan.ts';
import { formatFinding, type Finding } from './review.ts';

type Scripts = Config['scripts'];

export const IMPLEMENT_TURNS = 60;

/** What an agent that changes code may do. Without a list, it may run every npm script. */
export function implementAccess(scripts: Scripts) {
  const commands = scripts?.map((name) => `Bash(npm run ${name} *)`) ?? ['Bash(npm run *)'];
  return {
    tools: ['Read', 'Glob', 'Grep', 'Edit', 'Write', ...(commands.length > 0 ? ['Bash'] : [])],
    // Edit rules also cover Write. A bare "Edit" would allow changes outside the worktree.
    allowedTools: ['Read(./**)', 'Edit(./**)', ...commands],
    maxTurns: IMPLEMENT_TURNS,
  };
}

/** Tells the agent which commands it has. */
export function describeShell(scripts: Scripts): string {
  if (scripts === undefined) return 'Your only shell commands are `npm run` scripts.';
  const names = scripts.map((name) => `\`npm run ${name}\``);
  const last = names.pop();
  if (last === undefined) return 'You cannot run shell commands.';
  return names.length === 0
    ? `Your only shell command is ${last}.`
    : `Your only shell commands are ${names.join(', ')} and ${last}.`;
}

export interface Assignment {
  task: string;
  plan: Plan;
  protectedFiles: string[];
  scripts: Scripts;
  /** The end of the last failed check's output. */
  failedOutput: string | null;
  /** Problems that the review found in the previous version. */
  findings: Finding[];
}

/** Lets the agent change the code, or fix what a check or the review found. */
export async function implement(
  runAgent: RunAgent,
  { task, plan, protectedFiles, scripts, failedOutput, findings }: Assignment,
): Promise<void> {
  await runAgent({
    step: 'implement',
    prompt: renderPrompt('implement.md', {
      task,
      plan: JSON.stringify(plan, null, 2),
      shell: describeShell(scripts),
      hint: scripts?.length === 0 ? '' : ' Use them to check your work.',
      protected: protectedFiles.join('\n'),
      findings: findings.length === 0 ? '' : describeFindings(findings),
      failure: failedOutput === null ? '' : describeFailedCheck(failedOutput),
    }),
    ...implementAccess(scripts),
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
