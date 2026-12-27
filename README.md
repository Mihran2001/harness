# my-harness

A command-line tool that takes a coding task through fixed steps in any project.

- `harness check` runs a project's own checks.
- `harness run` plans and implements a task on its own branch, then checks and commits it.

See [docs/PROGRESS.md](docs/PROGRESS.md) for what is built and [docs/PLAN.md](docs/PLAN.md) for what comes next.

## Install

You need Node.js 24 or later, on macOS or Linux.

```bash
npm ci
npm run build
npm link
```

`npm link` makes `harness` available in every folder. With nvm it applies to the active Node version only, so run it again after switching versions. After changing the source, run `npm run build` again.

To remove the command, run `npm uninstall -g my-harness`.

## Set up a project

Copy [templates/harness.json](templates/harness.json) into the project's root folder and adjust it. All fields are required, and unknown fields are errors.

| Field | Meaning |
| --- | --- |
| `setup` | Command that installs the project's dependencies |
| `verify.quick` | Fast checks |
| `verify.full` | All checks |
| `protected` | File patterns that the agent must not change |
| `maxBudgetUsd` | Money limit for one run, in US dollars |

The `protected` list is only validated for now. It is enforced from phase 3.

## Check a project

Run these in the folder that contains `harness.json`:

```bash
harness check          # runs verify.full
harness check --quick  # runs verify.quick
```

## Run a task

Run this in the root of a git repository. `harness.json` must be committed.

```bash
harness run "Add a --version option"
```

1. **Prepare:** creates the branch `harness/<run-id>` and a worktree in `~/.harness/worktrees/`, then runs `setup`. Uncommitted changes and ignored files such as `.env` are not included.
2. **Plan:** the agent reads the code and suggests a plan.
3. **Approve:** you approve the plan, give feedback or cancel.
4. **Implement and check:** the agent makes the changes and the harness runs `verify.full`. There are 3 attempts in total.
5. **Deliver:** the harness commits the result on the run's branch. It never pushes.

State and logs are in `.harness/runs/<run-id>/` in your project. Worktrees are kept after every run. To remove one, run `git worktree remove <path>`.

### Cost

The harness uses Claude Sonnet 5.6 and your existing Claude Code sign-in. With a Claude plan, runs count towards your plan's usage limits, and the cost shown is only an estimate. If `ANTHROPIC_API_KEY` is set, runs are billed to that key, and the harness warns you.

`maxBudgetUsd` is checked after each model response, so a run can go slightly over it.

### Safety

Use this only on projects you trust. The agent's file tools are limited to the worktree, but it can run any `npm run` script and can edit `package.json`. Those scripts are not limited to the worktree.

## Exit codes

| Code | Meaning |
| --- | --- |
| 0 | Success |
| 1 | The checks failed, or the task could not be finished |
| 2 | Wrong usage, or `harness.json` is missing or invalid |
| 3 | You cancelled, or a turn or money limit was reached |
