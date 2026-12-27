import { lstatSync, readFileSync, readlinkSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { readCommittedFile } from './git.ts';

/** Returns the files that match a protected pattern. Paths are relative to the project. */
export function findProtected(files: string[], patterns: string[]): string[] {
  const matchers = patterns.map(toRegExp);
  return files.filter((file) => matchers.some((matcher) => matcher.test(file.normalize('NFC'))));
}

/**
 * Works like .gitignore: a pattern without "/" matches in every folder, others start at the root.
 * A pattern that matches a folder covers everything in it. Only *, ** and ? are special.
 * Upper and lower case count as equal, because macOS treats them as the same file.
 */
function toRegExp(pattern: string): RegExp {
  const trimmed = pattern.normalize('NFC').replace(/\/+$/, '');
  const prefix = trimmed.includes('/') ? '' : '(?:.*/)?';
  const body = trimmed
    .replace(/^\//, '')
    .replace(/\*\*\/|\*\*|\*|\?|[\\^$.|+()[\]{}]/g, (part) => {
      switch (part) {
        case '**/':
          return '(?:.*/)?';
        case '**':
          return '.*';
        case '*':
          return '[^/]*';
        case '?':
          return '[^/]';
        default:
          return `\\${part}`;
      }
    });
  return new RegExp(`^${prefix}${body}(?:/.*)?$`, 'is');
}

/** Returns why the agent may not edit a file, or undefined if it may. */
export function refuseEdit(file: string, folder: string, patterns: string[]): string | undefined {
  const root = realpathSync(folder);
  const named = path.resolve(folder, file);
  const real = resolveLinks(named);
  const relative = path.relative(root, real);
  if (relative === '' || relative.startsWith('..') || path.isAbsolute(relative)) {
    return `${file} is outside the project folder.`;
  }
  // Check the name as well as its target, because a protected file can itself be a link.
  const names = [relative, path.relative(folder, named), path.relative(root, named)];
  const [match] = findProtected(names, patterns);
  if (match === undefined) return undefined;
  return `${match} is protected by harness.json. Do not change it. Finish the task without it.`;
}

/** Resolves symlinks, also for files that do not exist yet. */
function resolveLinks(file: string): string {
  try {
    return realpathSync(file);
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error;
  }
  const parent = path.dirname(file);
  if (parent === file) return file;
  const inRealParent = path.join(resolveLinks(parent), path.basename(file));
  const isLink = lstatSync(inRealParent, { throwIfNoEntry: false })?.isSymbolicLink();
  if (!isLink) return inRealParent;
  return resolveLinks(path.resolve(path.dirname(inRealParent), readlinkSync(inRealParent)));
}

/** Describes changed scripts in all changed package.json files. Empty if there are none. */
export function describeScriptChanges(folder: string, commit: string, files: string[]): string {
  return files
    .filter((file) => path.basename(file).toLowerCase() === 'package.json')
    .flatMap((file) => {
      const before = readScripts(() => readCommittedFile(folder, commit, file));
      const after = readScripts(() => readFileSync(path.join(folder, file), 'utf8'));
      const names = [...new Set([...Object.keys(before), ...Object.keys(after)])];
      return names
        .filter((name) => before[name] !== after[name])
        .map((name) =>
          [
            `${file}: ${name}`,
            `  old: ${before[name] ?? '(none)'}`,
            `  new: ${after[name] ?? '(removed)'}`,
          ].join('\n'),
        );
    })
    .join('\n');
}

/** A missing or broken file has no scripts that npm could run. */
function readScripts(read: () => string | undefined): Record<string, string> {
  try {
    const data = JSON.parse(read() ?? '{}') as { scripts?: Record<string, unknown> } | null;
    return Object.fromEntries(
      Object.entries(data?.scripts ?? {}).map(([name, script]) => [name, String(script)]),
    );
  } catch {
    return {};
  }
}
