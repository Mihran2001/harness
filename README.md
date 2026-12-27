# my-harness

A command-line tool that takes a coding task through fixed steps in any project.

So far it has one command, `harness check`, which runs a project's own checks. See [docs/PROGRESS.md](docs/PROGRESS.md) for what is built and [docs/PLAN.md](docs/PLAN.md) for what comes next.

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

`harness check` uses only the `verify` commands. The other fields are validated now and used in later phases.

## Use

Run these in the folder that contains `harness.json`:

```bash
harness check          # runs verify.full
harness check --quick  # runs verify.quick
```

| Exit code | Meaning |
| --- | --- |
| 0 | The checks passed |
| 1 | The checks failed |
| 2 | Wrong usage, or `harness.json` is missing or invalid |
