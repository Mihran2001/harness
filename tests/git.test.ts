import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import { applyPatch, createPatch } from '../src/git.ts';
import { git, makeProject, makeRepo } from './helpers.ts';

test.each([
  ['a text file that ends with blank lines', 'one\ntwo\n\n\n', 'ONE\ntwo\n\n\n'],
  ['a file without a last line break', 'one', 'two'],
  ['a file that becomes empty', 'one\n', ''],
  ['a binary file', '\0\u0001one', '\0\u0002two'],
])('a patch gives back %s', (_, before, after) => {
  const repo = makeRepo();
  writeFileSync(path.join(repo, 'a'), before);
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'before');
  const copy = path.join(makeProject(), 'copy');
  git(repo, 'clone', '-q', repo, copy);

  writeFileSync(path.join(repo, 'a'), after);
  writeFileSync(path.join(repo, 'new'), 'new file\n\n');
  applyPatch(copy, createPatch(repo, 'HEAD'));
  expect(readFileSync(path.join(copy, 'a'), 'utf8')).toBe(after);
  expect(readFileSync(path.join(copy, 'new'), 'utf8')).toBe('new file\n\n');
});

test('an empty patch changes nothing', () => {
  const repo = makeRepo();
  applyPatch(repo, createPatch(repo, 'HEAD'));
  expect(git(repo, 'status', '--porcelain')).toBe('');
});
