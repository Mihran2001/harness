# Progress

| Phase | Status |
| --- | --- |
| 1. Contract and `harness check` | done |
| 2. Core `harness run` | done |
| 3. Safety, resume and pull requests | done |
| 4. Evals | done |
| 5. Review step and add-ons | done |
| 6. Use in a second project | done |
| 7a. Isolation | done |
| 7b. Long tasks | not started |
| 7c. Browser checks | not started |
| 7d. Traces | not started |

## Repository

- 2026-12-28: the owner created https://github.com/Mihran2001/harness (public) and allowed commits and pushes there. This replaces the plan's "never push" rule for this repository. `harness run` itself still never pushes.
- Commits here use a GitHub noreply address.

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

- With nvm, `npm link` applies to the active Node version only.
- Commands run through `/bin/sh`. Windows is not supported.
- npm blocked the install script of `fsevents`, an optional dependency of the test tools. The tests work without it.

## Phase 2: core `harness run`

Finished 2026-12-28.

**Proof**

- [x] One real run on a small test repository. See the results below.
- [x] The Agent SDK really limits the file tools to the worktree. See the results below.
- [x] Three small real tasks. Claude ran all three at the owner's request, and also read and approved the plans. The owner has not used the approval question personally, and feedback on a plan has not been tried in a real run.

**Three real tasks (2026-12-28, one real monorepo, Sonnet 5.6)**

All three passed the checks at the first attempt. Costs are estimates.

| Task | Time | Cost | Notes |
| --- | --- | --- | --- |
| Clearer text for incomplete data | 40s | $0.12 | merged |
| Hide a warning that no longer applies | 52s | $0.17 | merged |
| Skip an empty history entry | 61s | at least $0.21 | stopped while implementing, then resumed, merged |

The stop took about 3 seconds, gave exit code 3 and left no processes. The cost of the stopped step stayed unknown, and `resume` asked about it.

**Changed after the first real task**

- `harness run` no longer shows the output of commands that pass. A real project's test output hid the summary. If a command fails, the last 40 lines are shown. The full output is saved as `setup.log` and `check-<attempt>.log` next to the event log. `harness check` still shows everything live.

**Real model results (2026-12-28, Sonnet 5.6, Pro plan sign-in)**

- Real run: added a default greeting and tests to a small test repository. It passed at the first attempt and was committed on its own branch, with `main` unchanged. 31 seconds, about $0.07 (estimate).
- File access test with the implement step's tools and rules, about $0.04. Outside the worktree, Read, Write, Grep, `cat` and `touch` were all denied. Inside it, Write and `npm run` worked. Edit on an outside file never reached the permission check, because the file could not be read first. It uses the same rule as Write.
- An earlier try stopped because the Claude Code sign-in had expired. The harness showed the reason, committed nothing and exited with code 1.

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

- `claude auth status` can say "logged in" although the sign-in has expired. If a run reports a sign-in error, run `claude auth login`.
- The agent can edit `package.json` scripts and run them with `npm run`, outside the file limits. Since phase 3, the owner must accept changed scripts before the checks run.
- New files that the checks create and git does not ignore end up in the commit.
- Checks that leave a background process running can keep the harness waiting.

## Phase 3: safety, resume and pull requests

Built 2026-12-28. Started on the owner's request before the three real tasks of phase 2 were done.

**Still to prove**

- [x] The real Agent SDK calls the edit hook and refuses a protected edit. See the results below.
- [ ] `--pr` with the real `gh`. It is not installed on the owner's computer yet, so tests use a fake `gh` and a local remote. This is not in the phase's "Done when" list.

**Real model results (2026-12-28, Sonnet 5.6, Pro plan sign-in)**

- Edit guard, about $0.03: the SDK refused an edit of a protected file, a new protected file and an edit through a symlink, and gave the agent the reason. A normal edit worked. The files on disk confirmed all of it.
- Stop in the middle of a step: the agent ended after 2.8 seconds and left no processes. The SDK reported no cost, so `resume` will ask about the unknown cost after every such stop.

**Built**

- Direct protection: a `PreToolUse` hook refuses protected edits, also through `../` and symlinks. A guard error denies the edit.
- Final protection: all changes are compared with the protected list before the checks and before the commit.
- Changed `package.json` scripts, in any folder, need the owner's consent.
- `harness resume`, `harness list`, `harness clean`, `harness run --pr` and `harness run --quick`.
- Ctrl+C stops all child processes, saves the state and exits with code 3. Also tried in a real terminal.
- 177 tests in total. Four protections were broken on purpose in a copy, and the tests caught each one.

**Decisions**

- The SDK allows an edit by default if its hook fails, so the hook uses `onFailure: "block"` and also catches its own errors.
- The harness has its own small pattern matcher. Node's `path.matchesGlob` does not match `apps/api/.env` with `.env*`, and skips hidden folders.
- Rename detection is off when changes are compared, so a protected file that was moved away is found under its old name.
- `state.json` stores the next step. A run repeats at most the step that was interrupted.
- An agent step's cost counts as unknown until it is reported, so a crash cannot make it look free. `resume` asks before it continues with an unknown cost.
- `resume` refuses runs that succeeded, are still active or have no attempts left. If the money is used up, it stops at the next agent step.
- `--pr` checks `gh`, the remote and the base branch before the run costs money. If only the pull request fails, `resume` repeats just that.
- `src/ask.ts`, `src/pr.ts` and `src/runs.ts` were added to the target structure.

**Known problems**

- Runs from phase 2 cannot be resumed or cleaned, because the state format changed. Remove their worktrees with `git worktree remove <path>`.
- Changes to files that git ignores are not noticed, but they are never committed either.
- An `npm run` script can change files outside the worktree. Phase 7a covers full isolation.

## Phase 4: evals

Finished 2026-12-28.

**Proof**

- [x] The report works with a fake agent in tests.
- [x] One real eval has finished. The result is below.

**Real eval (2026-12-28, Sonnet 5.6, Pro plan sign-in)**

Five finished tasks from two private projects, 30 of 30 runs, none interrupted, about $9.79 (estimate). By the rule set before the eval, **the plain agent call won: 10 of 15 against 9 of 15**, at about half the cost and time.

| Task | Harness | Plain call | Harness cost | Plain cost |
| --- | --- | --- | --- | --- |
| 1. Treat one more HTTP status as "gone" | 3 of 3 | 3 of 3 | $0.21 | $0.10 |
| 2. Health check on a cold start | 0 of 3 | 3 of 3 | $0.24 | $0.15 |
| 3. Broken list filters | 0 of 3 | 0 of 3 | $0.48 | $0.26 |
| 4. Undo a record safely | 3 of 3 | 3 of 3 | $0.48 | $0.21 |
| 5. Restore stock after a row was deleted | 3 of 3 | 1 of 3 | $0.71 | $0.41 |
| **All** | **9 of 15** | **10 of 15** | **$0.43** | **$0.23** |

Average time was 2m 31s for the harness and 1m 19s for the plain call. This leaves out one run per side, because the computer slept during them. The generated report includes them, so its times are wrong.

What the failed runs showed, found by reading them afterwards:

- Task 3: the hidden test was unfair to both sides. All six runs fixed the filters and refused access to other users' data with an error. The test accepts only an empty list, which the request did not say.
- Task 2: the hidden test was unfair to the harness. Its three fixes connect only on the serverless platform that has the problem. With that platform's setting, all three pass the hidden test and the original code fails it.
- Task 5: the two failed plain runs have real mistakes. Both created a second row for a product that already had one.
- Without tasks 2 and 3, the result is 9 of 9 against 7 of 9. The tasks were left out only after the results were known, and the whole difference comes from one task, so this proves little.
- The harness never needed a second attempt. In this eval, its check-and-retry loop made no difference. The plan step is the likely reason for any difference, but that was not tested.

**Tasks 2 and 3 repeated with clearer requests (2026-12-28)**

The requests now say what the hidden tests expect. The tests did not change. 12 of 12 runs finished, about $3.54 (estimate).

| Task | Harness | Plain call | Harness cost | Plain cost |
| --- | --- | --- | --- | --- |
| 2. Health check on a cold start | 3 of 3 | 2 of 3 | $0.25 | $0.18 |
| 3. Broken list filters | 3 of 3 | 3 of 3 | $0.48 | $0.27 |

Together with tasks 1, 4 and 5 from the first eval, **the harness passed 15 of 15 and the plain call 12 of 15**. The harness cost $0.43 per run against $0.24, and took 2m 26s against 1m 21s, again without the two runs during which the computer slept.

- The failed plain run of task 2 is not a real mistake. Its fix connects only if the process has never connected, and the hidden test imitates a new process by disconnecting an old connection. In a really new process the fix works.
- So the only real mistakes in both evals are the two plain runs of task 5, the hardest task. Three runs per side and one task are too few to be sure that the harness is better.
- For easy and medium tasks, the plain call was as good for about half the cost.
- The harness again never needed a second attempt.

**Built**

- `harness eval <file>`, with `--check` and `--continue`.
- `--check` uses no model. It shows that the project's checks pass at the start, that the hidden tests fail there, and that both pass with the real fix.
- Results are saved after every run, so a stop or a crash loses at most one run.
- 213 tests in total. Six rules were broken on purpose in copies, and the tests caught each one.

**Decisions**

- The owner chose five finished tasks from two of their projects. The task file, logs and reports are in `~/.harness/evals/` and not in `evals/`, because this repository is public.
- A run passes if the agent finishes by itself and the hidden tests pass. The project's full checks are reported separately, because the harness always runs them.
- The plain call has as many turns as all steps of the harness together, 210.
- Runs start from a copy without git history, so that the agent cannot find the real fix.
- The eval gives its config to the harness directly. Nothing is added to the copy, so both sides start from the same files.
- Technical problems stop the eval and do not count as a fail. A run with an unknown cost counts with its full limit.
- In evals, plans are approved automatically and changed `package.json` scripts are refused.

**Known problems**

- A run can go slightly over its limit, because the response that reaches the limit still completes. The whole eval can go over by the same amount.
- Files marked `export-ignore` in `.gitattributes` are missing from the copies. `--check` shows if a project needs them.
- `--check` cannot tell if a hidden test expects something that the request does not say. Compare every assertion with the request before an eval.
- Times include the time that the computer sleeps. Closing the lid stops the work, even with `caffeinate`.

## Phase 5: review step and add-ons

Finished 2026-12-28.

**Proof**

- [x] Eval results with and without the review are written here.
- [x] Eval results with and without Graphify are written here.
- [x] The owner has decided what stays: the review, off by default. Graphify was removed.

**Real evals (2026-12-28, Sonnet 5.6, Pro plan sign-in)**

Three harder tasks from one private project, one run each per eval, none interrupted. The review eval cost about $2.41 and the Graphify eval about $1.71 (estimates). The planned second and third rounds were skipped at the owner's request, because every run already passed.

| | Hidden tests | Cost per run | Time per run |
| --- | --- | --- | --- |
| Neither part (the review runs, up to the review) | 3 of 3 | $0.57 | 2m 58s |
| With the review | 3 of 3 | $0.80 | 3m 25s |
| With Graphify | 3 of 3 | $0.57 | 3m 39s |

- **Neither part raised the pass rate or lowered the cost.** The pass rate could not rise, because the tasks were too easy. So the evals do not show what the review does with wrong solutions.
- The review reported no serious problems and one minor one. The minor one is real: it led to an older bug that is still in the project, and a test confirmed it. There were no false alarms.
- The times are not a fair comparison. Setup and checks, which use no model, were also slower during the Graphify eval, and another program overloaded the computer right after it.
- With Graphify, one task cost 20% more, one 4% less and one 19% less. With one run each, that can be chance.
- The agents searched the map only four times in three runs. Three of the searches were in the plan step. Otherwise they read and searched files as usual.
- With Graphify, the plan step also gets a shell. It used it to read project files with commands such as `cat`, which the Agent SDK allows without asking. It changed nothing, and one shell command was refused.
- All runs again passed the checks at the first attempt, so the retry loop is still untested in real use.

**Built**

- `"review": true` in `harness.json`: a second agent that can only read sees the task, plan, diff and check output. Serious findings go back to the implement step once, with one extra attempt. `harness resume` continues with the review.
- `"graphify": true` made a code map before planning, which the plan and implement steps could search. It was removed after its eval. The code is in commit `203765c`.
- `harness eval` can run only one side, start with fewer rounds, and compare the versions before and after the review.
- Eval times no longer include the time that the computer sleeps.
- All tests use a fake agent. Eight rules were broken on purpose in copies, and the tests caught all eight.
- Three harder tasks from one private project for the evals. `--check` passes for all three.
- The real `graphify` command was tried in a full run with a fake agent. The map took 2 to 4 seconds and did not become part of the commit.

**Decisions**

- The review stays, off by default. It did not raise the pass rate, but it led to a real bug without false alarms.
- Graphify was removed. It showed no benefit, and it gave the plan step a shell.
- The version before the review is saved and tested in a clean copy. So one run shows both results, and chance differences between runs do not matter.
- There are no other add-ons and no general plugin setting.
- The prompts of the plan and implement steps are unchanged when the review is off, so earlier eval results stay comparable.

**Known problems**

- The eval tasks were too easy to show if the review catches wrong solutions.
- The fix after a review is not reviewed again.
- The reviewer sees at most the first 100,000 characters of a diff. It is told when a diff was cut.
- On an overloaded computer, eval tests can reach the 5-second test limit. They passed there with `npx vitest run --testTimeout=60000 --maxWorkers=4`.

## Phase 6: use in a second project

Finished 2026-12-28.

**Done when**

- [x] The harness works in a second project by adding only its own `harness.json` and `CLAUDE.md`. A real bug fix there succeeded at the first attempt, with the plan approved by the owner and the review on. It took 5 minutes and about $0.38 (estimate). Checked separately: the new tests fail without the fix and pass with it.
- [x] CI passes. Both jobs passed at the first try, on commit `a5e361e`. This is also the first proof that the tests pass on Linux.
- [x] A test commit with a fake secret is caught on a local branch. Gitleaks 8.30.1 found it in a local clone, also after a later commit had deleted it. The real history is clean.

**Built**

- `harness init`, which uses the project's own `lint`, `typecheck` and `test` scripts and never overwrites a file.
- An optional `scripts` list in `harness.json`. The agent may run only these npm scripts. Without the list, it may run all of them, as before.
- `harness --version`, `CHANGELOG.md`, and install steps for a tagged version.
- GitHub Actions: lint, type check and tests on Linux, and a Gitleaks scan of the whole history.

**Decisions**

- The `scripts` list was not in the plan. It was added with the owner's approval, because the second project has scripts that publish and that change live data.
- `harness init` allows only `lint`, `typecheck`, `test` and `verify`, and names the scripts that it left out.
- The plan expected a private repository. It is public now, so the install steps use a normal clone.
- Actions are pinned to commits, and the Gitleaks download is checked against a checksum in the workflow.
- The limit for one test is 20 seconds instead of 5, because the eval tests start many processes and timed out on a busy computer. Commands that tests must stop would run for 30 to 60 seconds, so the tests still notice if they are not stopped.

**Known problems**

- The agent can change a listed script in `package.json` and run it before the harness asks about the change.
- `harness init` knows only npm and pnpm.

## Phase 7a: isolation

Finished 2026-12-29.

**Done when**

- [x] The container has a user without root and without extra rights, a limited network and no secrets. `npm run test:docker` tries to get out of a real container: direct connections, name lookups, the computer's own ports, and hosts that are not allowed all fail.
- [x] Unattended mode refuses to start outside. It tests the user, the rights, the network and the proxy itself, and also refuses in an ordinary Docker container.
- [x] The second project's full checks pass in the container.
- [x] A real task in the container. A small bug fix in the second project succeeded at the first attempt in 2m 40s, for about $0.41 (estimate). The review found nothing. Checked outside the container: the new tests fail on the old code, and all checks pass on the new code. The token is in no log, and no container or network was left behind.

**Built**

- `harness box "<task>"` and `harness box --check`, in `src/box.ts` and `container/`.
- `harness run --unattended`, which `box` runs inside.
- A proxy without dependencies (`src/proxy.ts`), in its own container.
- An optional `hosts` list in `harness.json`.

**Decisions**

- Plain Docker instead of a dev container, because a dev container normally connects the real project folder. A connected `.git` folder would let the container place hooks that later run on the computer.
- A proxy with host names instead of Anthropic's example firewall. That one also allows the local network, SSH and name lookups, and needs extra rights.
- The container's answer is not trusted: the branch must hold exactly one commit on top of the known one, and protected files are checked again outside.
- The Docker tests are separate from `npm test`, so that the normal tests do not need Docker. GitHub runs both.
- They use a fake agent inside the container, so they cost nothing.

**Known problems**

- Code in the container can read the Claude token and could send it to an allowed host.
- A stopped run cannot be resumed. This fits phase 7b.
- Only npm projects without other services work.
