import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { config, planned, run, writes } from './fake-run.ts';
import { git, makeProject, makeRepo } from './helpers.ts';

afterEach(() => {
  vi.unstubAllEnvs();
});

/** A repository with a local remote, and a fake gh that writes down its arguments. */
function setUpRemote({ signedIn = true } = {}) {
  const repo = makeRepo(config);
  const remote = makeProject();
  git(remote, 'init', '-q', '--bare');
  git(repo, 'remote', 'add', 'origin', remote);
  git(repo, 'push', '-q', 'origin', 'main');

  const bin = makeProject();
  const log = path.join(bin, 'log');
  const gh = path.join(bin, 'gh');
  writeFileSync(
    gh,
    `#!/bin/sh
if [ "$1" = auth ]; then exit ${signedIn ? '0' : '1'}; fi
[ -f "${bin}/broken" ] && { echo gh-is-down >&2; exit 1; }
printf '%s\\n' "$@" >> "${log}"
echo https://github.com/o/r/pull/1
`,
  );
  chmodSync(gh, 0o755);
  vi.stubEnv('PATH', `${bin}:${process.env['PATH'] ?? ''}`);
  return { repo, remote, bin, log };
}

describe('harness run --pr', () => {
  test('pushes the branch and opens a pull request after the checks pass', async () => {
    const { repo, remote, log } = setUpRemote();
    const result = await run({ repo, pr: true, steps: [planned, writes('done.txt')] });
    expect(result.code).toBe(0);
    expect(git(remote, 'rev-parse', result.branch)).toBe(git(repo, 'rev-parse', result.branch));
    expect(git(remote, 'rev-parse', 'main')).toBe(git(repo, 'rev-parse', 'main'));
    const args = readFileSync(log, 'utf8');
    expect(args).toMatch(/^pr\ncreate\n/);
    expect(args).toContain(`--base\nmain\n--head\n${result.branch}\n--title\nAdd a greeting\n`);
    expect(result.text).toContain('https://github.com/o/r/pull/1');
  });

  test('pushes nothing when the checks fail', async () => {
    const { repo, remote, log } = setUpRemote();
    const steps = [planned, writes('a'), writes('b'), writes('c')];
    expect((await run({ repo, pr: true, steps })).code).toBe(1);
    expect(git(remote, 'branch', '--list')).not.toContain('harness');
    expect(existsSync(log)).toBe(false);
  });

  test('never pushes without --pr', async () => {
    const { repo, remote } = setUpRemote();
    await run({ repo, steps: [planned, writes('done.txt')] });
    expect(git(remote, 'branch', '--list')).not.toContain('harness');
  });

  test('can resume when only the pull request failed', async () => {
    const { repo, bin } = setUpRemote();
    writeFileSync(path.join(bin, 'broken'), '');
    const first = await run({ repo, pr: true, steps: [planned, writes('done.txt')] });
    expect(first.code).toBe(1);
    expect(first.text).toContain('gh-is-down');
    writeFileSync(path.join(bin, 'gh'), readFileSync(path.join(bin, 'gh'), 'utf8').replace('/broken', '/x'));
    const second = await run({ ...first, resume: first.id, steps: [] });
    expect(second.code).toBe(0);
    expect(second.requests).toEqual([]);
  });

  test('checks gh and the remote before starting', async () => {
    const { repo } = setUpRemote({ signedIn: false });
    await expect(run({ repo, pr: true, steps: [] })).rejects.toThrow('gh auth login');
    expect(existsSync(path.join(repo, '.harness'))).toBe(false);

    setUpRemote();
    await expect(run({ pr: true, steps: [] })).rejects.toThrow('origin');
  });

  test('requires the current branch to exist on the remote', async () => {
    const { repo } = setUpRemote();
    git(repo, 'switch', '-q', '-c', 'local-only');
    await expect(run({ repo, pr: true, steps: [] })).rejects.toThrow('local-only');
  });
});
