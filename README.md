# my-harness

A command-line tool that takes a coding task through fixed steps in any project.

- `harness check` runs a project's own checks.
- `harness run` plans and implements a task on its own branch, then checks and commits it.
- `harness resume`, `list` and `clean` manage earlier runs.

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

### Protected files

Patterns work like `.gitignore`, with `*`, `**` and `?`:

- `.env*` has no `/`, so it matches in every folder.
- `migrations/**` contains a `/`, so it starts at the project's root. Use `**/migrations/**` for every folder.
- Upper and lower case count as equal. Exceptions with `!` are not supported.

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
5. **Deliver:** the harness commits the result on the run's branch. It pushes only with `--pr`.

The output of setup and checks is shown only if they fail, and then only the end of it. The full output, the state and the event log are in `.harness/runs/<run-id>/` in your project. Worktrees are kept after every run.

| Option | Effect |
| --- | --- |
| `--quick` | Skips the plan approval, but never the checks or the protection |
| `--pr` | Pushes the run's branch to `origin` and opens a pull request after the checks pass. Needs the [GitHub CLI](https://cli.github.com), signed in with `gh auth login`. Never merges or force-pushes. |

### Stop, continue and clean up

Ctrl+C stops the agent and all commands, and saves the run.

```bash
harness list
harness resume <run-id>
harness clean <run-id>
```

`resume` continues after the last finished step. If the cost of an interrupted step is unknown, it asks before it continues. `clean` removes the worktree, and the branch if it has no commits. It asks before it deletes work that is not committed.

### Cost

The harness uses Claude Sonnet 5.6 and your existing Claude Code sign-in. With a Claude plan, runs count towards your plan's usage limits, and the cost shown is only an estimate. If `ANTHROPIC_API_KEY` is set, runs are billed to that key, and the harness warns you.

`maxBudgetUsd` is checked after each model response, so a run can go slightly over it.

### Safety

- The agent's file tools are limited to the worktree and cannot edit protected files.
- Before the checks and again before the commit, the harness compares all changes with the protected list. If one matches, nothing is committed.
- If the agent changed scripts in a `package.json`, you see them and decide before the checks run.

Use this only on projects you trust. The agent can run any `npm run` script, also one it has just changed. Those scripts are not limited to the worktree. The harness also cannot see changes to files that git ignores, but it never commits them.

## Exit codes

| Code | Meaning |
| --- | --- |
| 0 | Success |
| 1 | The checks failed, or the task could not be finished |
| 2 | Wrong usage, or `harness.json` is missing or invalid |
| 3 | You stopped or cancelled it, or a turn or money limit was reached |
