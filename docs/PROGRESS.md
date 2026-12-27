# Progress

| Phase | Status |
| --- | --- |
| 1. Contract and `harness check` | done |
| 2. Core `harness run` | in progress |
| 3. Safety, resume and pull requests | not started |
| 4. Evals | not started |
| 5. Review step and add-ons | not started |
| 6. Use in a second project | not started |
| 7a. Isolation | not started |
| 7b. Long tasks | not started |
| 7c. Browser checks | not started |
| 7d. Traces | not started |

## Phase 1: contract and `harness check`

Finished 2026-12-28.

**Built**

- `harness check` and `harness check --quick`, with live output and exit codes 0, 1 and 2.
- Strict validation of `harness.json`. All problems are listed at once, each with its field and a fix.
- 37 tests. The CLI tests run the built command in temporary folders.
- `npm link` was used to run `harness` from another folder.

**Decisions**

- TypeScript is pinned to 6.0.3, because typescript-eslint 8.77.0 supports only versions below 6.1. TypeScript 7 is already out.
- Node 24 or later is required.
- `harness.json` is read only from the current folder. Parent folders are not searched.
- Harness messages go to stderr, so stdout holds only the project's own output.
- Any failing check exits with code 1. The command's original exit code is shown in the message.
- `protected` may be an empty list. Blank commands and patterns are errors.

**Known problems**

- Ctrl+C stops the command, but exit code 3 is not guaranteed until phase 3.
- With nvm, `npm link` applies to the active Node version only.
- Commands run through `/bin/sh`. Windows is not supported.
- npm blocked the install script of `fsevents`, an optional dependency of the test tools. The tests work without it.

## Phase 2: core `harness run`

Built 2026-12-28. Not done yet.

**Still to prove**

- [ ] One real run on a small test repository.
- [ ] The Agent SDK really limits the file tools to the worktree. Tests with a fake agent cannot show this.
- [ ] Three small real tasks, tried by the owner.

**Built**

- `harness run "<task>"` with prepare, plan, approve, implement, check and deliver.
- State in `state.json` and events in `events.jsonl`, under `.harness/runs/<run-id>/`.
- 91 tests in total. The workflow tests use real temporary git repositories and a fake agent.
- A lint rule that allows only `src/agent.ts` to import the Agent SDK.

**Decisions**

- Agent SDK 0.3.358, pinned. Model: Claude Sonnet 5.6, set in `src/agent.ts`, to use less of the owner's Pro plan limits.
- File tools are allowed with `Read(./**)` and `Edit(./**)`. A bare `Edit` would approve changes anywhere on the computer. The Edit rule also covers Write.
- `strictMcpConfig` is on and auto memory is off, because `settingSources` does not stop either from loading.
- Retries and new plans start a fresh agent session. A resumed session includes earlier costs in its total.
- A cost of zero counts as unknown, because the SDK can report zero after a crash.
- A `success` result with `is_error`, and a refusal, count as agent errors.
- The run must start in the repository root, and `harness.json` must be committed.
- The run stops if `setup` leaves files that git does not ignore, if the agent changed nothing, or if the agent made a commit itself.
- Git hooks run on the final commit. If one refuses, nothing is committed.
- `src/git.ts`, `src/prompts.ts`, `src/exit.ts` and `src/steps/approve.ts` were added to the target structure.

**Known problems**

- The agent can edit `package.json` scripts and run them with `npm run`, outside the file limits. Phase 3 covers this.
- New files that the checks create and git does not ignore end up in the commit.
- Checks that leave a background process running can keep the harness waiting.
- Ctrl+C cancels at the approval question. Elsewhere it stops the harness without saving the state. Phase 3 covers this.
