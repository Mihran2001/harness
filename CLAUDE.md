# my-harness

A TypeScript CLI that takes a coding task through fixed steps.

## Before you start

- Read `docs/PLAN.md` and `docs/PROGRESS.md`. The working rules in the plan apply to every session.
- Work only on the first phase that is not done. Show a plan and wait for approval before writing code.
- Commit when the phase is finished and push `main` to `origin`. Never force-push. Then stop.

## Commands

- `npm run lint`, `npm run typecheck`
- `npm test` builds first, because the CLI tests run `dist/cli.js`
- `npm run test:docker` tests the locked container. It needs Docker. Run it after changes to `container/`, `src/box.ts`, `src/docker.ts`, `src/proxy.ts` or `src/isolation.ts`

## Rules

- The GitHub repository is public. Never commit secrets, private project details or personal email addresses.
- Ask before adding a runtime dependency.
- Do not add code, files or settings for later phases.
- Never weaken a test, lint rule or check to make it pass.
- Tests must never make paid model calls.
- Only `src/agent.ts` may import the Agent SDK. Read its current docs before changing that file.
- Exit codes are defined in `docs/PLAN.md`. Harness messages go to stderr; stdout holds only project output.
- Keep TypeScript below 6.1 until typescript-eslint supports newer versions.
