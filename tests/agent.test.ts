import { describe, expect, test } from 'vitest';
import { createAgent, type AgentRequest, type QueryFunction } from '../src/agent.ts';

const request: AgentRequest = {
  step: 'plan',
  prompt: 'do it',
  folder: '/work',
  tools: ['Read'],
  allowedTools: ['Read(./**)'],
  maxTurns: 7,
  maxBudgetUsd: 1.5,
  onActivity: () => undefined,
};

const success = {
  type: 'result',
  subtype: 'success',
  is_error: false,
  result: 'done',
  stop_reason: 'end_turn',
  num_turns: 2,
  total_cost_usd: 0.25,
  permission_denials: [],
};

function failure(subtype: string, fields: object = {}) {
  return { ...success, subtype, is_error: true, result: undefined, errors: ['it broke'], ...fields };
}

/** A fake SDK that yields these messages and then, optionally, throws. */
function fakeQuery(messages: object[], thrown?: Error): QueryFunction {
  return async function* () {
    await Promise.resolve();
    for (const message of messages) yield message as never;
    if (thrown) throw thrown;
  };
}

describe('createAgent', () => {
  test('returns the output, cost and turns of a successful call', async () => {
    const agent = createAgent(fakeQuery([{ ...success, structured_output: { a: 1 } }]));
    expect(await agent(request)).toMatchObject({
      outcome: 'success',
      costUsd: 0.25,
      turns: 2,
      output: { a: 1 },
    });
  });

  test('locks the session down and passes on the limits', async () => {
    let options: Parameters<QueryFunction>[0]['options'] | undefined;
    const agent = createAgent((params) => {
      options = params.options;
      return fakeQuery([success])(params);
    });
    await agent({ ...request, outputSchema: { type: 'object' } });
    expect(options).toMatchObject({
      cwd: '/work',
      model: 'claude-sonnet-5-6',
      tools: ['Read'],
      allowedTools: ['Read(./**)'],
      permissionMode: 'dontAsk',
      settingSources: ['project'],
      strictMcpConfig: true,
      maxTurns: 7,
      maxBudgetUsd: 1.5,
      outputFormat: { type: 'json_schema', schema: { type: 'object' } },
    });
    expect(options?.env).toMatchObject({
      PATH: process.env['PATH'],
      CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
    });
  });

  test.each([
    ['error_max_turns', 'turn_limit'],
    ['error_max_budget_usd', 'budget_limit'],
    ['error_during_execution', 'error'],
    ['error_max_structured_output_retries', 'error'],
  ])('maps %s to %s, even when the SDK throws afterwards', async (subtype, outcome) => {
    const agent = createAgent(fakeQuery([failure(subtype)], new Error('thrown later')));
    const result = await agent(request);
    expect(result).toMatchObject({ outcome, costUsd: 0.25 });
    expect(result.message).toBe('it broke');
  });

  test('treats a success result with is_error as an error', async () => {
    const agent = createAgent(fakeQuery([{ ...success, is_error: true, result: 'Not logged in' }]));
    expect(await agent(request)).toMatchObject({ outcome: 'error', message: 'Not logged in' });
  });

  test('treats a refusal as an error', async () => {
    const agent = createAgent(fakeQuery([{ ...success, stop_reason: 'refusal' }]));
    expect(await agent(request)).toMatchObject({ outcome: 'error' });
  });

  test('reports an unknown cost when the SDK throws without a result', async () => {
    const agent = createAgent(fakeQuery([], new Error('crashed')));
    expect(await agent(request)).toMatchObject({
      outcome: 'error',
      message: 'crashed',
      costUsd: null,
    });
  });

  test('reports an unknown cost when there is no result at all', async () => {
    expect(await createAgent(fakeQuery([]))(request)).toMatchObject({
      outcome: 'error',
      costUsd: null,
    });
  });

  test('treats a zero cost as unknown', async () => {
    const agent = createAgent(fakeQuery([failure('error_during_execution', { total_cost_usd: 0 })]));
    expect(await agent(request)).toMatchObject({ outcome: 'error', costUsd: null });
  });

  test('uses the last result but keeps the last known cost', async () => {
    const crash = failure('error_during_execution', { total_cost_usd: 0 });
    expect(await createAgent(fakeQuery([success, crash]))(request)).toMatchObject({
      outcome: 'error',
      costUsd: 0.25,
    });
  });

  test('reports tool calls and denied tools, but not the internal output tool', async () => {
    const activity: string[] = [];
    const agent = createAgent(
      fakeQuery([
        {
          type: 'assistant',
          message: {
            content: [
              { type: 'text', text: 'hm' },
              { type: 'tool_use', name: 'Edit', input: { file_path: '/work/src/a.ts' } },
              { type: 'tool_use', name: 'Bash', input: { command: 'npm run lint' } },
              { type: 'tool_use', name: 'StructuredOutput', input: {} },
            ],
          },
        },
        { ...success, permission_denials: [{ tool_name: 'Bash' }] },
      ]),
    );
    const result = await agent({ ...request, onActivity: (text) => activity.push(text) });
    expect(activity).toEqual(['Edit src/a.ts', 'Bash npm run lint']);
    expect(result.denied).toEqual(['Bash']);
  });
});
