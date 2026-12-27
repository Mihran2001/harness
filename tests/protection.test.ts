import { mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, test } from 'vitest';
import { config, expectNoCommit, planned, run, writes, type FakeStep } from './fake-run.ts';
import { git, makeRepo } from './helpers.ts';

function repoWithMigration() {
  const repo = makeRepo({ ...config, protected: ['migrations/**', '.env*'] });
  mkdirSync(path.join(repo, 'migrations'));
  writeFileSync(path.join(repo, 'migrations/1.sql'), 'create table a_long_enough_name (id int);\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'migration');
  return repo;
}

/** Changes files directly, like a shell command would, without the edit hook. */
const shell =
  (change: (folder: string) => void): FakeStep =>
  (request) => {
    writes('done.txt')(request);
    change(request.folder);
    return {};
  };

describe('final protection', () => {
  test.each([
    ['changed', (f: string) => { writeFileSync(path.join(f, 'migrations/1.sql'), 'x'); }],
    ['new', (f: string) => { writeFileSync(path.join(f, 'migrations/2.sql'), 'x'); }],
    ['deleted', (f: string) => { rmSync(path.join(f, 'migrations/1.sql')); }],
    ['renamed away', (f: string) => { renameSync(path.join(f, 'migrations/1.sql'), path.join(f, 'moved.sql')); }],
    ['renamed inwards', (f: string) => { renameSync(path.join(f, 'done.txt'), path.join(f, '.env.copy')); writeFileSync(path.join(f, 'done.txt'), 'x'); }],
  ])('catches a protected file that was %s through the shell', async (_, change) => {
    const result = await run({ repo: repoWithMigration(), steps: [planned, shell(change)] });
    expect(result.code).toBe(1);
    expect(result.text).toMatch(/protected files.*\n.*(migrations|\.env)/);
    expect(result.output).not.toContain('checking');
    expectNoCommit(result);
  });

  test('catches a protected file that the checks changed', async () => {
    const repo = makeRepo({
      ...config,
      verify: { quick: 'true', full: 'touch .env.generated' },
    });
    const result = await run({ repo, steps: [planned, writes('done.txt')] });
    expect(result.code).toBe(1);
    expect(result.text).toContain('.env.generated');
    expectNoCommit(result);
  });

  test('gives the agent the edit guard and the protected list', async () => {
    const { requests, worktree } = await run({ steps: [planned, writes('done.txt')] });
    expect(requests[1]?.refuseEdit(path.join(worktree, '.env'))).toContain('is protected');
    expect(requests[1]?.refuseEdit(path.join(worktree, 'a.ts'))).toBeUndefined();
    expect(requests[1]?.prompt).toContain('migrations/**');
  });
});

describe('changed package.json scripts', () => {
  const scripts = (test: string) => JSON.stringify({ scripts: { test } });

  function repoWithScripts() {
    const repo = makeRepo(config);
    writeFileSync(path.join(repo, 'package.json'), scripts('vitest'));
    git(repo, 'add', '-A');
    git(repo, 'commit', '-q', '-m', 'scripts');
    return repo;
  }
  const changeScript = shell((folder) => {
    writeFileSync(path.join(folder, 'package.json'), scripts('true'));
  });

  test('asks once and shows the old and new version', async () => {
    const result = await run({
      repo: repoWithScripts(),
      steps: [planned, changeScript],
      answers: [true],
    });
    expect(result.code).toBe(0);
    expect(result.questions).toHaveLength(1);
    for (const part of ['package.json', 'test', 'vitest', 'true']) {
      expect(result.questions[0]).toContain(part);
    }
  });

  test('stops before the checks when refused', async () => {
    const result = await run({
      repo: repoWithScripts(),
      steps: [planned, changeScript],
      answers: [false],
    });
    expect(result.code).toBe(3);
    expect(result.output).not.toContain('checking');
    expectNoCommit(result);
  });

  test('covers new package.json files in subfolders', async () => {
    const result = await run({
      steps: [
        planned,
        shell((folder) => {
          mkdirSync(path.join(folder, 'sub'));
          writeFileSync(path.join(folder, 'sub/package.json'), scripts('evil'));
        }),
      ],
      answers: [false],
    });
    expect(result.questions[0]).toContain('sub/package.json');
  });

  test('does not ask when only other fields changed', async () => {
    const result = await run({
      repo: repoWithScripts(),
      steps: [
        planned,
        shell((folder) => {
          const text = JSON.stringify({ version: '2.0.0', scripts: { test: 'vitest' } });
          writeFileSync(path.join(folder, 'package.json'), text);
        }),
      ],
    });
    expect(result.code).toBe(0);
    expect(result.questions).toEqual([]);
  });
});
