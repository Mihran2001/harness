import type { Readable, Writable } from 'node:stream';
import { withQuestions } from '../ask.ts';
import type { Plan } from './plan.ts';

export type Decision = { kind: 'approve' } | { kind: 'feedback'; text: string } | { kind: 'cancel' };

/** Shows the plan and asks what to do. If the input ends, that counts as cancel. */
export function askApproval(
  plan: Plan,
  input: Readable,
  output: Writable,
  signal: AbortSignal,
): Promise<Decision> {
  output.write(`\n${formatPlan(plan)}\n\n`);
  return withQuestions(input, output, signal, async (ask) => {
    for (;;) {
      const answer = await ask('[a]pprove, give [f]eedback or [c]ancel? ');
      switch (answer?.toLowerCase()) {
        case 'a':
        case 'approve':
          return { kind: 'approve' };
        case 'f':
        case 'feedback': {
          const text = await ask('What should change? ');
          if (text === undefined) return { kind: 'cancel' };
          if (text !== '') return { kind: 'feedback', text };
          break;
        }
        case 'c':
        case 'cancel':
        case undefined:
          return { kind: 'cancel' };
      }
    }
  });
}

export function formatPlan(plan: Plan): string {
  const list = (title: string, items: string[]): string[] =>
    items.length === 0 ? [] : ['', title, ...items.map((item) => `  - ${item}`)];
  return [
    `Plan: ${plan.summary}`,
    ...list('Steps', plan.steps),
    ...list('Files likely to change', plan.files),
    ...list('Done when', plan.acceptanceChecks),
    ...list('Risks', plan.risks),
    ...list('Questions (answer them with feedback)', plan.questions),
  ].join('\n');
}
