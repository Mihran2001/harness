# my-harness

A command-line tool that takes a coding task through fixed steps in any project.

- `harness init` creates the two files that a project needs.
- `harness check` runs a project's own checks.
- `harness run` plans and implements a task on its own branch, then checks and commits it.
- `harness resume`, `list` and `clean` manage earlier runs.
- `harness eval` compares the harness with one plain agent call on saved tasks.

See [docs/PROGRESS.md](docs/PROGRESS.md) for what is built and [docs/PLAN.md](docs/PLAN.md) for what comes next. Changes are listed in [CHANGELOG.md](CHANGELOG.md).

## Install

You need Node.js 24 or later and git, on macOS or Linux.

```bash
git clone --branch v0.1.0 https://github.com/Mihran2001/harness.git my-harness
cd my-harness
npm ci
npm run build
npm link
```

Check it with `harness --version`. `npm link` makes `harness` available in every folder. With nvm it applies to the active Node version only, so run it again after switching versions. After changing the source, run `npm run build` again.

To update, run `git fetch --tags`, `git checkout <version>`, `npm ci` and `npm run build` in the same folder.

To remove the command, run `npm uninstall -g my-harness`.

## Set up a project

Run this in the root of a git repository:

```bash
harness init
```

It creates `harness.json` and a short `CLAUDE.md`, and never overwrites a file. It uses the `lint`, `typecheck` and `test` scripts from `package.json`. If there are none, it writes an example to edit. Read both files, try `harness check`, then commit them.

All fields in this table are required, and unknown fields are errors.

| Field | Meaning |
| --- | --- |
| `setup` | Command that installs the project's dependencies |
| `verify.quick` | Fast checks |
| `verify.full` | All checks |
| `protected` | File patterns that the agent must not change |
| `maxBudgetUsd` | Money limit for one run, in US dollars |

Three fields are optional:

| Field | Meaning |
| --- | --- |
| `scripts` | The npm scripts that the agent may run. Without it, the agent may run all of them, also ones that publish or change data. `harness init` always writes it. |
| `hosts` | More hosts that `harness box` may connect to, for example `["fastdl.mongodb.org"]`. |
| `review` | With `true`, a second agent reviews the result after the checks pass. It can only read, and it does not see the first agent's conversation. Serious problems go back to be fixed once, and the checks run again. Minor ones are only shown. Off by default, because it costs about 40% more and evals did not show a higher pass rate. Consider it for risky changes. |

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
4. **Implement and check:** the agent makes the changes and the harness runs `verify.full`. There are 3 attempts in total, and one more if a review finds serious problems.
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

Use this only on projects you trust. The agent can run the scripts listed in `scripts`, or every `npm run` script if there is no list. It can also change what a listed script does and then run it. Those scripts are not limited to the worktree. The harness also cannot see changes to files that git ignores, but it never commits them.

## Unattended runs

`harness box` does a task in a locked Docker container and never asks anything:

```bash
harness box --check
harness box "<task>"
```

Start with `--check`. It runs the project's `setup` and `verify.full` in the container, without a model, and shows which hosts were blocked.

- The container gets only the files of the last commit. It does not get the history, uncommitted files such as `.env`, or anything else from your computer.
- The user is not root, and has no extra rights.
- The network is cut off. A proxy connects only to `api.anthropic.com`, `registry.npmjs.org` and the project's `hosts`, and only over HTTPS.
- Every question counts as "no". For example, the run stops if the agent changes npm scripts.
- At the end, the new branch is in your project and the logs are in `.harness/box/`. Protected files are checked again on your side. Nothing is merged or pushed.
- If a run fails, `unfinished.patch` next to the logs holds the changes. Such a run cannot be resumed.

The container needs a token for your Claude plan. Create it, then save it in the macOS Keychain, which asks for it:

```bash
claude setup-token
security add-generic-password -a "$USER" -s my-harness -w
```

Then start runs like this:

```bash
CLAUDE_CODE_OAUTH_TOKEN="$(security find-generic-password -s my-harness -w)" harness box "<task>"
```

Code in the container could read this token, and could send data to the allowed hosts. So use `box` only for projects and packages that you trust, and keep `hosts` short.

The container has Node.js 24 and npm. Projects that need another package manager, a database server or other services do not work in it yet.

## Compare with a plain agent call

`harness eval` runs each saved task 3 times with the harness and 3 times with one plain agent call. Both sides get the same request, model, tools, protected files and money limit.

```bash
harness eval tasks.json --check     # tests the tasks themselves, without a model
harness eval tasks.json             # shows the highest cost and asks before it starts
harness eval tasks.json --continue  # goes on with the last unfinished eval
```

A task is a fix that you have already made, with tests that prove it:

```json
{
  "maxBudgetUsd": 15,
  "tasks": [
    {
      "name": "empty-search",
      "repository": "/path/to/project",
      "start": "1a2b3c4",
      "request": "Searching for nothing must show all items.",
      "solution": "5d6e7f8",
      "tests": ["tests/search.test.ts"],
      "prove": "npx vitest run tests/search.test.ts",
      "config": {
        "setup": "npm ci",
        "verify": { "quick": "npm run lint", "full": "npm run lint && npm test" },
        "protected": [".env*"],
        "maxBudgetUsd": 1
      }
    }
  ]
}
```

- `start` is the commit before your fix, and `solution` is the fix. The test files are taken from `solution`.
- `"sides": ["harness"]` next to `maxBudgetUsd` leaves out the plain call. `"rounds": 1` runs everything once instead of 3 times. You can raise it later and go on with `--continue`.
- With `"review": true` in `config`, the report also compares the versions before and after the review. Both come from the same run.
- `config` has the same fields as `harness.json`. Its `maxBudgetUsd` is the limit for one run. The one at the top is for the whole eval, and a run starts only if its own limit still fits.
- Every run works in a new copy without the project's history. The tests are added after the agent has finished. Your project is not changed.
- A run passes if the agent finishes by itself and the hidden tests pass. Technical problems, such as a usage limit, stop the eval, and `--continue` repeats that run.

Reports and logs are in `~/.harness/evals/`. They contain code from your projects, so keep the task file and the reports out of public repositories.

## Exit codes

| Code | Meaning |
| --- | --- |
| 0 | Success |
| 1 | The checks failed, or the task could not be finished |
| 2 | Wrong usage, or `harness.json` is missing or invalid |
| 3 | You stopped or cancelled it, or a turn or money limit was reached |
