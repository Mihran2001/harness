export const EXIT = { success: 0, failed: 1, usage: 2, stopped: 3 } as const;

export type ExitCode = (typeof EXIT)[keyof typeof EXIT];

export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Ends a run on purpose. The message is shown as is, without a stack trace. */
export class StopError extends Error {
  readonly exitCode: ExitCode;

  constructor(message: string, exitCode: ExitCode) {
    super(message);
    this.exitCode = exitCode;
  }
}

export function stoppedByUser(): StopError {
  return new StopError('you stopped it', EXIT.stopped);
}
