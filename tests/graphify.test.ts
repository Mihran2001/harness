import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { config, expectNoCommit, planned, run, writes, type FakeStep } from './fake-run.ts';
import { git, makeProject, makeRepo } from './helpers.ts';

afterEach(() => {
  vi.unstubAllEnvs();
});

/** Puts a fake graphify first in PATH. It writes down its arguments and makes a small map. */
function installGraphify(update = 'mkdir -p "$GRAPHIFY_OUT" && echo map > "$GRAPHIFY_OUT/graph.json"') {
  const bin = makeProject();
  const log = path.join(bin, 'log');
  const file = path.join(bin, 'graphify');
  writeFileSync(
    file,
    `#!/bin/sh\necho "$@" >> "${log}"\nif [ "$1" = update ]; then ${update}; fi\n`,
  );
  chmodSync(file, 0o755);
  vi.stubEnv('PATH', `${bin}:${process.env['PATH'] ?? ''}`);
  return log;
}

const makeMapRepo = (change: object = {}) => makeRepo({ ...config, graphify: true, ...change });
const noFindings: FakeStep = () => ({ output: { findings: [] } });

describe('graphify', () => {
  test('is off by default', async () => {
    const log = installGraphify();
    const { requests } = await run({ steps: [planned, writes('done.txt')] });
    expect(existsSync(log)).toBe(false);
    for (const { prompt } of requests) expect(prompt).not.toContain('graphify');
  });

  test('makes the map before planning, outside the worktree and the commit', async () => {
    const log = installGraphify();
    let mapExists = false;
    const result = await run({
      repo: makeMapRepo(),
      steps: [
        (request) => {
          mapExists = existsSync(findMap(request.prompt));
          return planned(request);
        },
        writes('done.txt'),
      ],
    });
    expect(result.code).toBe(0);
    expect(mapExists).toBe(true);
    expect(readFileSync(log, 'utf8')).toContain('update .');
    expect(findMap(result.requests[0]?.prompt ?? '')).not.toContain(result.worktree);
    expect(git(result.repo, 'diff', '--name-only', 'main', result.branch)).toBe('done.txt');
    expect(git(result.repo, 'status', '--porcelain')).toBe('');
  });

  test('lets the first two steps search the map, but nothing else', async () => {
    installGraphify();
    const { requests } = await run({
      repo: makeMapRepo({ review: true }),
      steps: [planned, writes('done.txt'), noFindings],
    });
    const search = ['Bash(graphify query *)', 'Bash(graphify explain *)', 'Bash(graphify affected *)'];
    const [planning, implementing, reviewing] = requests;
    expect(planning?.tools).toEqual(['Read', 'Glob', 'Grep', 'Bash']);
    expect(planning?.allowedTools).toEqual(['Read(./**)', ...search]);
    expect(implementing?.tools).toEqual(['Read', 'Glob', 'Grep', 'Edit', 'Write', 'Bash']);
    expect(implementing?.allowedTools).toEqual([
      'Read(./**)',
      'Edit(./**)',
      'Bash(npm run *)',
      ...search,
    ]);
    // The map shows the code before the change, so it would mislead the reviewer.
    expect(reviewing?.prompt).not.toContain('graphify');
    expect(reviewing?.tools).not.toContain('Bash');
  });

  test('stops before anything starts if graphify is not installed', async () => {
    const repo = makeMapRepo();
    const bin = makeProject();
    const realGit = git(repo, '--exec-path');
    vi.stubEnv('PATH', `${bin}:${realGit}:/usr/bin:/bin`);
    await expect(run({ repo, steps: [] })).rejects.toThrow('graphify');
    expect(git(repo, 'worktree', 'list').split('\n')).toHaveLength(1);
    expect(git(repo, 'branch')).toBe('* main');
  });

  test('stops before planning if the map cannot be made', async () => {
    installGraphify('echo no-parser >&2; exit 4');
    const result = await run({ repo: makeMapRepo(), steps: [] });
    expect(result.code).toBe(1);
    expect(result.output).toContain('no-parser');
    expect(result.text).toContain('graphify failed with exit code 4');
    expectNoCommit(result);
  });

  test('works in a folder whose name has spaces and quotes', async () => {
    installGraphify();
    const parent = makeProject();
    const repo = path.join(parent, "it's a project");
    git(parent, 'clone', '-q', makeMapRepo(), repo);
    git(repo, 'config', 'user.name', 'Test');
    git(repo, 'config', 'user.email', 'test@example.com');
    const result = await run({ repo, steps: [planned, writes('done.txt')] });
    expect(result.code).toBe(0);
    const map = path.join('.harness/runs', result.id, 'graph/graph.json');
    expect(existsSync(path.join(result.repo, map))).toBe(true);
  });
});

function findMap(prompt: string): string {
  return /--graph '([^']+)'/.exec(prompt)?.[1] ?? '';
}
