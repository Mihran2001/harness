import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, test } from 'vitest';
import { findProtected, refuseEdit } from '../src/guard.ts';
import { makeProject } from './helpers.ts';

describe('findProtected', () => {
  test.each([
    ['.env', '.env*', true],
    ['.env.local', '.env*', true],
    ['apps/api/.env', '.env*', true],
    ['apps/api/environment.ts', '.env*', false],
    ['migrations/a/b.sql', 'migrations/**', true],
    ['MIGRATIONS/a.sql', 'migrations/**', true],
    ['packages/db/migrations/a.sql', 'migrations/**', false],
    ['packages/db/migrations/a.sql', '**/migrations/**', true],
    ['migrations/a.sql', '**/migrations/**', true],
    ['migrations/a.sql', 'migrations', true],
    ['migrations/a.sql', 'migrations/', true],
    ['src/migrations.ts', 'migrations', false],
    ['.github/workflows/ci.yml', '.github/**', true],
    ['x/.hidden/y', 'x/**', true],
    ['harness.json', 'harness.json', true],
    ['sub/harness.json', '/harness.json', false],
    ['harnessXjson', 'harness.json', false],
    ['app/[id]/page.tsx', 'app/[id]/**', true],
    ['a/b/c.ts', 'a/*/c.ts', true],
    ['a/b/b/c.ts', 'a/*/c.ts', false],
    ['a1.ts', 'a?.ts', true],
  ])('%s with %s: %s', (file, pattern, expected) => {
    expect(findProtected([file], [pattern])).toEqual(expected ? [file] : []);
  });
});

describe('refuseEdit', () => {
  const patterns = ['.env*', 'migrations/**'];

  function project() {
    const folder = makeProject();
    mkdirSync(path.join(folder, 'migrations'));
    mkdirSync(path.join(folder, 'src'));
    writeFileSync(path.join(folder, 'migrations', '1.sql'), '');
    writeFileSync(path.join(folder, 'src', 'a.ts'), '');
    return folder;
  }

  test('allows normal files, new or existing', () => {
    const folder = project();
    expect(refuseEdit(path.join(folder, 'src/a.ts'), folder, patterns)).toBeUndefined();
    expect(refuseEdit(path.join(folder, 'new/deep/b.ts'), folder, patterns)).toBeUndefined();
    expect(refuseEdit('src/a.ts', folder, patterns)).toBeUndefined();
  });

  test('refuses protected files, new or existing', () => {
    const folder = project();
    expect(refuseEdit(path.join(folder, 'migrations/1.sql'), folder, patterns)).toContain(
      'migrations/1.sql is protected',
    );
    expect(refuseEdit(path.join(folder, 'api/.env'), folder, patterns)).toContain('is protected');
  });

  test('sees through ../', () => {
    const folder = project();
    const file = `${folder}/src/../migrations/1.sql`;
    expect(refuseEdit(file, folder, patterns)).toContain('is protected');
    expect(refuseEdit('src/../../elsewhere.ts', folder, patterns)).toContain('outside');
  });

  test('sees through symlinks to files and folders', () => {
    const folder = project();
    symlinkSync('../migrations/1.sql', path.join(folder, 'src/link.ts'));
    symlinkSync('migrations', path.join(folder, 'folder-link'));
    symlinkSync('../.env', path.join(folder, 'src/dangling'));
    for (const file of ['src/link.ts', 'folder-link/new.sql', 'src/dangling']) {
      expect(refuseEdit(path.join(folder, file), folder, patterns)).toContain('is protected');
    }
  });

  test('refuses a protected name that is a symlink to a normal file', () => {
    const folder = project();
    symlinkSync('src/a.ts', path.join(folder, '.env'));
    expect(refuseEdit(path.join(folder, '.env'), folder, patterns)).toContain('is protected');
  });

  test('refuses a symlink that leads outside the folder', () => {
    const folder = project();
    symlinkSync(makeProject(), path.join(folder, 'out'));
    expect(refuseEdit(path.join(folder, 'out/x.ts'), folder, patterns)).toContain('outside');
  });
});
