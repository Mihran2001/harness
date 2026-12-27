# Progress

| Phase | Status |
| --- | --- |
| 1. Contract and `harness check` | done |
| 2. Core `harness run` | not started |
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
