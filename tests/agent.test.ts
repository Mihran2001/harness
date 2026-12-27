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
  refuseEdit: () => undefined,
  signal: new AbortController().signal,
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

  describe('edit guard', () => {
    /** Returns what the registered hook answers for one tool call. */
    async function askHook(refuseEdit: AgentRequest['refuseEdit'], tool_input: unknown) {
      let options: Parameters<QueryFunction>[0]['options'] | undefined;
      const agent = createAgent((params) => {
        options = params.options;
        return fakeQuery([success])(params);
      });
      await agent({ ...request, refuseEdit });
      const matcher = options?.hooks?.PreToolUse?.[0];
      const answer = await matcher?.hooks[0]?.(
        { hook_event_name: 'PreToolUse', tool_name: 'Edit', tool_input } as never,
        undefined,
        { signal: request.signal },
      );
      return { matcher, answer };
    }

    const denied = (reason: unknown) => ({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: reason,
      },
    });

    test('covers all file editing tools and blocks if the hook itself fails', async () => {
      const { matcher } = await askHook(() => undefined, { file_path: 'a' });
      expect(matcher).toMatchObject({ matcher: 'Edit|Write|NotebookEdit', onFailure: 'block' });
    });

    test('refuses an edit and tells the agent why', async () => {
      const refuse = (file: string) => (file === '.env' ? '.env is protected' : undefined);
      expect((await askHook(refuse, { file_path: '.env' })).answer).toEqual(
        denied('.env is protected'),
      );
      expect((await askHook(refuse, { notebook_path: '.env' })).answer).toEqual(
        denied('.env is protected'),
      );
      expect((await askHook(refuse, { file_path: 'a.ts' })).answer).toEqual({});
    });

    test('denies when the guard throws', async () => {
      const broken = () => {
        throw new Error('guard bug');
      };
      expect((await askHook(broken, { file_path: 'a.ts' })).answer).toEqual(
        denied(expect.stringContaining('guard bug')),
      );
    });

    test('denies an edit without a file path', async () => {
      expect((await askHook(() => undefined, {})).answer).toEqual(denied(expect.any(String)));
    });
  });

  test('reports a stop with an unknown cost when the user aborts', async () => {
    const user = new AbortController();
    const agent = createAgent(async function* ({ options }) {
      yield* [];
      const aborted = new Promise((resolve) => {
        options.abortController?.signal.addEventListener('abort', resolve);
      });
      user.abort();
      await aborted;
      throw new Error('aborted');
    });
    expect(await agent({ ...request, signal: user.signal })).toMatchObject({
      outcome: 'stopped',
      costUsd: null,
    });
  });
});
