import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, test } from 'vitest';
import { cloneCommit, findHead, importBranch } from '../src/git.ts';
import { git, makeProject, makeRepo } from './helpers.ts';

const branch = 'harness/20261228-000000-abcd';

function commit(folder: string, name: string) {
  writeFileSync(path.join(folder, name), name);
  git(folder, 'add', '-A');
  git(folder, 'commit', '-q', '-m', name);
}

/** A project, and a copy of it that stands for the one in the container. */
function makeCopy() {
  const repo = makeRepo();
  commit(repo, 'old.txt');
  commit(repo, 'new.txt');
  const base = findHead(repo) ?? '';
  const copy = makeProject();
  cloneCommit(repo, base, copy);
  const send = () => {
    const bundle = path.join(makeProject(), 'bundle');
    git(copy, 'bundle', 'create', '--quiet', bundle, `${base}..refs/heads/${branch}`);
    return bundle;
  };
  return { repo, copy, base, send };
}

describe('cloneCommit', () => {
  test('copies one commit without history, link, hooks or uncommitted files', () => {
    const repo = makeRepo();
    commit(repo, 'old.txt');
    git(repo, 'rm', '-q', 'old.txt');
    commit(repo, 'new.txt');
    writeFileSync(path.join(repo, '.env'), 'secret');
    mkdirSync(path.join(repo, '.git', 'hooks'), { recursive: true });
    writeFileSync(path.join(repo, '.git', 'hooks', 'pre-commit'), 'exit 1');

    const copy = makeProject();
    cloneCommit(repo, findHead(repo) ?? '', copy);
    expect(git(copy, 'rev-list', '--count', '--all')).toBe('1');
    expect(git(copy, 'rev-parse', 'HEAD')).toBe(git(repo, 'rev-parse', 'HEAD'));
    expect(git(copy, 'remote')).toBe('');
    expect(git(copy, 'status', '--porcelain')).toBe('');
    expect(() => git(copy, 'cat-file', '-e', 'HEAD~1')).toThrow();
    expect(git(copy, 'config', 'user.email')).toBe(git(repo, 'config', 'user.email'));
    expect(() => git(copy, 'hash-object', '.git/hooks/pre-commit')).toThrow();
  });
});

describe('importBranch', () => {
  test('creates the branch and does not check it out', () => {
    const { repo, copy, base, send } = makeCopy();
    git(copy, 'switch', '-q', '-c', branch);
    commit(copy, 'done.txt');
    let seen: string[] = [];
    importBranch(repo, send(), branch, base, (files) => (seen = files));
    expect(seen).toEqual(['done.txt']);
    expect(git(repo, 'show', `${branch}:done.txt`)).toBe('done.txt');
    expect(git(repo, 'rev-parse', 'HEAD')).toBe(base);
    expect(git(repo, 'status', '--porcelain')).toBe('');
  });

  test('creates no branch if the files are not accepted', () => {
    const { repo, copy, base, send } = makeCopy();
    git(copy, 'switch', '-q', '-c', branch);
    commit(copy, 'harness.json');
    const refuse = () => {
      throw new Error('protected');
    };
    expect(() => {
      importBranch(repo, send(), branch, base, refuse);
    }).toThrow('protected');
    expect(git(repo, 'branch', '--list', 'harness/*')).toBe('');
  });

  test('refuses more than one commit', () => {
    const { repo, copy, base, send } = makeCopy();
    git(copy, 'switch', '-q', '-c', branch);
    commit(copy, 'one.txt');
    commit(copy, 'two.txt');
    expect(() => {
      importBranch(repo, send(), branch, base, () => undefined);
    }).toThrow('exactly one new commit');
    expect(git(repo, 'branch', '--list', 'harness/*')).toBe('');
  });

  test('never replaces an existing branch', () => {
    const { repo, copy, base, send } = makeCopy();
    git(repo, 'branch', branch);
    git(copy, 'switch', '-q', '-c', branch);
    commit(copy, 'done.txt');
    expect(() => {
      importBranch(repo, send(), branch, base, () => undefined);
    }).toThrow('already exists');
    expect(git(repo, 'rev-parse', branch)).toBe(base);
  });
});
