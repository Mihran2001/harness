import path from 'node:path';
import {
  query,
  type HookCallback,
  type Options,
  type SDKMessage,
  type SDKResultMessage,
} from '@anthropic-ai/claude-agent-sdk';

import { messageOf } from './exit.ts';

const MODEL = 'claude-sonnet-5-6';

export interface AgentRequest {
  /** "plain" is the single call that evals compare the harness with. */
  step: 'plan' | 'implement' | 'review' | 'plain';
  prompt: string;
  folder: string;
  /** Tools the agent can see. */
  tools: string[];
  /** Permission rules for calls that run without asking. All others are denied. */
  allowedTools: string[];
  maxTurns: number;
  maxBudgetUsd: number;
  /** JSON Schema for a structured answer. */
  outputSchema?: Record<string, unknown>;
  onActivity: (text: string) => void;
  /** Returns why the agent may not edit a file, or undefined if it may. */
  refuseEdit: (file: string) => string | undefined;
  /** Stops the agent when aborted. */
  signal: AbortSignal;
}

export interface AgentResult {
  outcome: 'success' | 'turn_limit' | 'budget_limit' | 'stopped' | 'error';
  message: string;
  /** Estimated cost, or null when it is unknown. Never treat null as zero. */
  costUsd: number | null;
  turns: number;
  /** Names of the tools whose calls were denied. */
  denied: string[];
  output?: unknown;
}

export type Agent = (request: AgentRequest) => Promise<AgentResult>;

export type QueryFunction = (params: {
  prompt: string;
  options: Options;
}) => AsyncIterable<SDKMessage>;

export function createAgent(runQuery: QueryFunction = query): Agent {
  return async (request) => {
    let result: SDKResultMessage | undefined;
    let costUsd: number | null = null;
    let thrown: unknown;
    const abortController = new AbortController();
    const abort = () => {
      abortController.abort();
    };
    request.signal.addEventListener('abort', abort);
    if (request.signal.aborted) abort();

    try {
      for await (const message of runQuery({
        prompt: request.prompt,
        options: { ...buildOptions(request), abortController },
      })) {
        if (message.type === 'assistant') reportToolCalls(message, request);
        if (message.type === 'result') {
          result = message;
          // The SDK reports zero after a crash, so zero counts as unknown.
          if (message.total_cost_usd > 0) costUsd = message.total_cost_usd;
        }
      }
    } catch (error) {
      // The SDK also throws after an error result. That result is reported below.
      thrown = error;
    } finally {
      request.signal.removeEventListener('abort', abort);
    }

    return {
      ...(request.signal.aborted
        ? { outcome: 'stopped', message: 'The agent was stopped.' }
        : describeOutcome(result, thrown)),
      costUsd,
      turns: result?.num_turns ?? 0,
      denied: result?.permission_denials.map((denial) => denial.tool_name) ?? [],
    };
  };
}

function buildOptions(request: AgentRequest): Options {
  return {
    cwd: request.folder,
    model: MODEL,
    systemPrompt: { type: 'preset', preset: 'claude_code' },
    tools: request.tools,
    allowedTools: request.allowedTools,
    permissionMode: 'dontAsk',
    settingSources: ['project'],
    // Without these two, claude.ai connectors and saved memory would still load.
    strictMcpConfig: true,
    env: { ...process.env, CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1' },
    hooks: {
      PreToolUse: [
        {
          matcher: 'Edit|Write|NotebookEdit',
          hooks: [createEditHook(request.refuseEdit)],
          // By default, the SDK allows the edit if the hook fails.
          onFailure: 'block',
        },
      ],
    },
    maxTurns: request.maxTurns,
    maxBudgetUsd: request.maxBudgetUsd,
    ...(request.outputSchema && {
      outputFormat: { type: 'json_schema', schema: request.outputSchema },
    }),
  };
}

function createEditHook(refuseEdit: AgentRequest['refuseEdit']): HookCallback {
  return (input) => {
    const reason = input.hook_event_name === 'PreToolUse' ? check(input.tool_input) : undefined;
    if (reason === undefined) return Promise.resolve({});
    return Promise.resolve({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: reason,
      },
    });
  };

  function check(toolInput: unknown): string | undefined {
    try {
      const { file_path, notebook_path } = toolInput as Record<string, unknown>;
      const file = file_path ?? notebook_path;
      if (typeof file !== 'string') return 'The edit was denied, because it names no file.';
      return refuseEdit(file);
    } catch (error) {
      return `The edit was denied, because the protection check failed: ${messageOf(error)}`;
    }
  }
}

function describeOutcome(
  result: SDKResultMessage | undefined,
  thrown: unknown,
): Pick<AgentResult, 'outcome' | 'message' | 'output'> {
  if (!result) {
    return {
      outcome: 'error',
      message: thrown === undefined ? 'The agent ended without a result.' : messageOf(thrown),
    };
  }

  if (result.subtype !== 'success') {
    const message = result.errors.join('; ') || result.subtype;
    if (result.subtype === 'error_max_turns') return { outcome: 'turn_limit', message };
    if (result.subtype === 'error_max_budget_usd') return { outcome: 'budget_limit', message };
    return { outcome: 'error', message };
  }

  // Failed API requests, such as a failed sign-in, also arrive as "success".
  if (result.is_error) {
    return { outcome: 'error', message: result.result || 'The agent reported an error.' };
  }
  if (result.stop_reason === 'refusal') {
    return { outcome: 'error', message: 'The model refused the request.' };
  }
  if (thrown !== undefined) return { outcome: 'error', message: messageOf(thrown) };
  return { outcome: 'success', message: result.result, output: result.structured_output };
}

function reportToolCalls(
  message: Extract<SDKMessage, { type: 'assistant' }>,
  { folder, onActivity }: AgentRequest,
): void {
  for (const block of message.message.content) {
    // The SDK uses StructuredOutput internally to return the answer.
    if (block.type !== 'tool_use' || block.name === 'StructuredOutput') continue;
    const input = block.input as Record<string, unknown>;
    const file = input['file_path'];
    const detail =
      typeof file === 'string'
        ? path.relative(folder, file)
        : [input['command'], input['pattern']].find((value) => typeof value === 'string');
    onActivity(detail === undefined ? block.name : `${block.name} ${detail}`);
  }
}
