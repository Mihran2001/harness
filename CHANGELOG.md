# Changelog

## Unreleased

- `harness box` does a task without questions, in a locked Docker container. With `--check`, it only runs the project's checks there.
- `harness run --unattended` never asks. It refuses to start outside that container.
- `hosts` in `harness.json` lists more hosts that the container may connect to.

## 0.1.0 (2026-12-28)

First version.

- `harness init` creates `harness.json` and `CLAUDE.md` in a project.
- `harness check` runs a project's own checks.
- `harness run` plans, implements, checks and commits a task on its own branch, with protected files, a money limit and an optional review.
- `harness resume`, `list` and `clean` manage earlier runs.
- `harness eval` compares the harness with one plain agent call.
- `scripts` in `harness.json` limits which npm scripts the agent may run.
