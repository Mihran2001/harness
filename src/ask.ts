import { createInterface } from 'node:readline';
import type { Readable, Writable } from 'node:stream';

/** Asks one question. Returns undefined if the input has ended. */
export type Ask = (question: string) => Promise<string | undefined>;

/** Lets a function ask the user questions. Stopping the run ends the input. */
export async function withQuestions<T>(
  input: Readable,
  output: Writable,
  signal: AbortSignal,
  use: (ask: Ask) => Promise<T>,
): Promise<T> {
  const reader = createInterface({ input, output });
  const lines = reader[Symbol.asyncIterator]();
  let ended = false;
  reader.once('close', () => {
    ended = true;
  });
  const close = () => {
    reader.close();
  };
  signal.addEventListener('abort', close);
  if (signal.aborted) close();

  try {
    return await use(async (question) => {
      // Piped input can end while lines are still waiting. The prompt then throws.
      if (!ended) {
        // Unlike plain output, this stays visible while the user edits their answer.
        reader.setPrompt(question);
        reader.prompt();
      }
      const line = await lines.next();
      return line.done ? undefined : line.value.trim();
    });
  } finally {
    signal.removeEventListener('abort', close);
    close();
  }
}

/** Asks a yes/no question. Everything except a clear yes counts as no. */
export function askYesNo(
  question: string,
  input: Readable,
  output: Writable,
  signal: AbortSignal,
): Promise<boolean> {
  return withQuestions(input, output, signal, async (ask) => {
    output.write(`\n${question}\n`);
    const answer = await ask('[y]es or [n]o? ');
    return /^y(es)?$/i.test(answer ?? '');
  });
}
