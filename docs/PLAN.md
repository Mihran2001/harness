# my-harness: build plan for Claude Code

You are building `my-harness`, a TypeScript command-line tool. It takes a coding task through fixed steps in any of my projects: prepare, plan, approve, implement, check, review, deliver.

This file describes all phases so that you understand the direction. **Build only one phase at a time.**

---

## 1. Working rules

Follow these in every session.

### One phase, then stop

1. Read this file and `docs/PROGRESS.md`. If `docs/PROGRESS.md` does not exist, create it with the phase list, all marked "not started".
2. Find the first phase that is not "done". That is the only phase you may work on.
3. Show me a short plan for that phase: files, behaviour, tests and open questions. **Wait for my approval before writing code.**
4. Build it. Do not add code, empty files, settings or dependencies for later phases.
5. Run lint, type check and tests. Show me the real output.
6. Go through the phase's "Done when" list. For each item, show how you proved it. If you could not prove an item, say so. Do not mark it done.
7. Update `docs/PROGRESS.md`: what was built, decisions made, known problems.
8. Commit with a clear message and push `main` to `origin`. Never force-push.
9. **Stop.** Tell me what I should try myself. Do not start the next phase until I say so, preferably in a new session.

### When something is unclear

- If a detail here conflicts with the real code or current documentation, stop and tell me. Do not work around it silently.
- Ask when a choice is hard to change later. For small choices, pick the simpler option and write it in `docs/PROGRESS.md`.
- Do not weaken a test, lint rule or check to make it pass.

### Agent SDK facts

- Your knowledge of the Claude Agent SDK may be out of date. Before writing SDK code, read the current docs and the types of the installed version:
  - https://code.claude.com/docs/en/agent-sdk/overview.md
  - https://code.claude.com/docs/en/agent-sdk/agent-loop
  - https://code.claude.com/docs/en/agent-sdk/permissions.md
  - https://code.claude.com/docs/en/agent-sdk/structured-outputs.md
- Automated tests must never make paid model calls. Use a fake agent.
- Ask me before any real model run, and tell me its money limit.
- Never ask me to paste an API key into the chat, and never write one to a file.

---

## 2. Technical decisions

These are already decided:

- Node.js (a current LTS version), npm, strict TypeScript, ES modules.
- Vitest for tests, Zod 4 for validation, Node's built-in `parseArgs` for the CLI.
- `@anthropic-ai/claude-agent-sdk` from phase 2, pinned to an exact version.
- Ask me before adding any other runtime dependency.
- **Only `src/agent.ts` may import the Agent SDK.** Everything else uses my own interface, so that the engine can be replaced or faked in tests.
- The order of steps lives in code, not in a prompt.
- The harness decides if a task is done by running the project's checks. It never trusts the agent's own claim.
- Do not build: a custom agent loop, web dashboard, terminal UI, parallel agents, vector database, or support for other model providers.

### Target structure

Create each file only in the phase that needs it.

```text
src/
  cli.ts          commands and exit codes
  config.ts       Zod schema and loading of harness.json
  command.ts      runs project commands
  workflow.ts     order of steps
  steps/          prepare, plan, implement, check, review, deliver
  agent.ts        the only file that imports the Agent SDK
  guard.ts        protected files
  state.ts        save and resume runs
  log.ts          JSONL events, time and cost
prompts/          one Markdown file per agent step
evals/            saved tasks
tests/
templates/        starter files for a project
docs/             PLAN.md, PROGRESS.md
```

### Exit codes

| Code | Meaning |
| --- | --- |
| 0 | Success |
| 1 | The project's checks failed, or the task could not be finished |
| 2 | Wrong usage, or `harness.json` is missing or invalid |
| 3 | Stopped by me, or by a turn or money limit |

---

## 3. Phases

### Phase 1: contract and `harness check`

No AI and no Agent SDK in this phase.

**Build**

- `harness check` reads `harness.json` from the current folder, runs `verify.full` and shows its output live.
- `harness check --quick` runs `verify.quick`.
- The config looks like this:

```json
{
  "setup": "npm ci",
  "verify": {
    "quick": "npm run lint && npm run typecheck",
    "full": "npm run lint && npm run typecheck && npm test"
  },
  "protected": [".env*", "migrations/**", ".github/**", "harness.json"],
  "maxBudgetUsd": 5
}
```

- All fields are required. `maxBudgetUsd` must be a positive number. Unknown fields are errors, so that typos are caught.
- Config errors name the field and explain the fix. No stack trace.
- Add `templates/harness.json`, a `README.md` with setup steps, and a `CLAUDE.md` under 40 lines for this repo.

**Done when**

- Tests cover: valid config, missing file, broken JSON, unknown field, wrong type, passing command, failing command, and `--quick`.
- The command can be run from another folder on my computer.

---

### Phase 2: core `harness run`

This is the most important phase.

**Build**

`harness run "<task>"` with these steps:

1. **Prepare.** Require a git repository. Create a run id, a new branch `harness/<run-id>` and a git worktree in `~/.harness/worktrees/<project>/<run-id>`, starting from the current commit. If I have uncommitted changes, warn me that they are not included. Run `setup` in the worktree. Do not copy `.env` files. If setup fails, stop with a clear message.
2. **Plan.** The agent can use only Read, Glob and Grep. It returns structured data checked with Zod: summary, steps, files likely to change, acceptance checks, risks and questions.
3. **Approve.** Show me the plan. I can approve, give feedback for a new plan, or cancel.
4. **Implement.** The agent gets the approved plan and can also use Edit, Write and `Bash(npm run *)`.
5. **Check.** The harness runs `verify.full` itself. If it fails, send the end of the output back to the implement step. Allow 3 attempts in total, then stop.
6. **Deliver.** The harness, not the agent, makes the commit on the run's branch. Print the branch, changed files, time and cost. Do not push.

Also:

- Set both `tools` and `allowedTools` for each step. `allowedTools` approves tools but does not hide the others.
- Use `permissionMode: "dontAsk"` and `settingSources: ["project"]`.
- `maxBudgetUsd` covers the whole run. After each step, subtract its cost and give the next step only what is left. If a cost is missing after a crash, stop. Do not treat it as zero.
- Give every step a turn limit.
- A single `query()` call can throw after it returns an error result. Handle both, without reporting the error twice.
- When converting Zod schemas for the SDK, use the JSON Schema version its docs ask for (`target: "draft-7"` when this plan was written).
- Save state in `.harness/runs/<run-id>/state.json` and events in `events.jsonl`, in the main project folder. Keep `.harness/` out of git through `.git/info/exclude`, without editing the project's `.gitignore`.
- Load `harness.json` once from the starting commit, so that changes made during the run cannot affect it.
- If a run fails, keep its worktree and tell me where it is.

**Done when**

- Tests with a fake agent cover: success at the first attempt, a failed check followed by success, 3 failures, plan feedback, cancel, money limit reached, turn limit reached, and an agent error.
- A test proves that nothing is committed when checks fail.
- After my approval, one real run on a small test repository finishes with a commit on its own branch.
- I have tried it on three small real tasks.

---

### Phase 3: safety, resume and pull requests

**Build**

- **Direct protection.** A `PreToolUse` hook blocks Edit and Write on protected files and tells the agent why. If the guard code throws an error, deny the action.
- **Final protection.** Before the commit, compare all changed, new, deleted and renamed files with the protected list. If one matches, do not commit. This also catches changes made through shell commands.
- If scripts in `package.json` changed, show them to me and ask before running checks or committing, because the agent could change what a check does.
- `harness resume <run-id>` continues from the last finished step.
- Ctrl+C stops child processes, saves the state and exits with code 3.
- `harness list` shows runs, and `harness clean <run-id>` removes one worktree. Ask before deleting work that is not committed.
- `harness run --pr` pushes the branch and opens a pull request with `gh`, but only after all checks pass. Never merge and never force-push.
- `harness run --quick` skips plan approval. It never skips the checks or protection.

**Done when**

- Tests prove: a protected edit is refused, a protected change made through the shell is caught, and a guard error denies the action.
- Tests prove that a stopped run resumes without repeating finished steps.
- Path tests cover `../`, symlinks and renamed files.

---

### Phase 4: evals

Before this phase I must provide 5 finished tasks from real projects. For each one: the repository, starting commit, request text and tests that prove the result. **If they are missing, stop and ask me.** Do not invent them.

**Build**

- `harness eval` runs each task 3 times with the harness and 3 times with one plain agent call that has the same model, tools and money limit.
- Every run starts from a clean copy. The hidden tests are added only after the agent has finished.
- Plan approval is automatic in evals. Say this in the report.
- The report shows pass rate, time and cost per task for both sides, and links to the logs.
- Before starting, show the number of runs and the highest possible cost, then ask me to confirm.
- Set one money limit for the whole eval.

**Done when**

- The report works with a fake agent in tests.
- One real eval has finished, and its result is written in `docs/PROGRESS.md` honestly, even if plain Claude Code wins.

---

### Phase 5: review step and add-ons

**Build**

- **Review step** after the checks pass. A new agent session with read-only tools sees the task, plan, diff and check results, but not the first agent's conversation. It returns structured findings: severity, file, line and reason.
- Serious findings go back to the implement step once. Then the checks run again.
- Optional add-ons in `harness.json`: skills or plugins to load, off by default. Try Graphify first.
- Test the review step and each add-on separately with `harness eval`.

**Done when**

- Eval results with and without each part are in `docs/PROGRESS.md`.
- Parts that did not raise the pass rate or lower the cost are off by default or removed. I make the final choice.

---

### Phase 6: use in a second project

**Build**

- `harness init` creates `harness.json` and a short `CLAUDE.md` from templates. It never overwrites existing files.
- Version numbers, a `CHANGELOG.md` and install steps for a private GitHub repository.
- GitHub Actions for this repo: lint, type check, tests and a secret scan with a pinned version of Gitleaks.

**Done when**

- The harness works in a second project by adding only its own `harness.json` and `CLAUDE.md`.
- CI passes, and a test commit with a fake secret is caught on a local branch.

---

### Phase 7: long and unattended work

Split this phase into four parts. Treat each part as its own phase, with its own plan, approval and stop.

- **7a. Isolation.** A dev container with a non-root user, limited outbound network and no production credentials. Unattended mode must refuse to start outside it.
- **7b. Long tasks.** A feature list in JSON where only the harness can mark a feature as passed. One feature per session, with a progress file between sessions.
- **7c. Browser checks.** Playwright CLI for the agent, and Playwright Test for checks that stay in the project.
- **7d. Traces.** Optional OpenTelemetry export, viewed in Arize Phoenix. Prompt and file content must stay out of traces. The JSONL log remains the main record.

**Done when**

- A feature that needs several sessions finishes unattended, stays inside its limits and leaves no half-built work.

---

## 4. Start now

Read `docs/PROGRESS.md` if it exists, find the next phase and show me your plan for that phase only. Wait for my approval.
