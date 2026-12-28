import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CONFIG_FILE, parseConfig, type Config } from './config.ts';
import { docker, requireDocker, streamDocker, type Listener } from './docker.ts';
import { EXIT, messageOf, StopError, stoppedByUser, type ExitCode } from './exit.ts';
import {
  cloneCommit,
  excludeLocally,
  findHead,
  importBranch,
  readCommittedFile,
  uncommittedChanges,
} from './git.ts';
import { findProtected } from './guard.ts';
import { PROXY_PORT, PROXY_READY, PROXY_REFUSED } from './proxy.ts';
import { createRunId, isRunId, requireRoot } from './steps/prepare.ts';

const TOKEN = 'CLAUDE_CODE_OAUTH_TOKEN';
const HOSTS = ['api.anthropic.com', 'registry.npmjs.org'];
const PROJECT = '/home/node/project';
/** The containers end by themselves after this time, even if the harness was killed. */
const LIFETIME = '12h';
const STOP_AFTER_MS = 15_000;

export interface BoxOptions extends Listener {
  folder: string;
  /** The task, or null to only run the project's setup and checks, without a model. */
  task: string | null;
  signal: AbortSignal;
  report: (message: string) => void;
  /** Used instead of the normal image, for tests. */
  image?: string;
}

/** Works on a task in a locked container, and brings back only the branch and the logs. */
export async function runBox(options: BoxOptions): Promise<ExitCode> {
  const { folder, task, signal, report } = options;
  requireRoot(folder);
  const commit = findHead(folder);
  if (commit === undefined) {
    throw new StopError('The repository has no commits yet. Make one first.', EXIT.usage);
  }
  const config = readConfig(folder, commit);
  if (task !== null && !process.env[TOKEN]) {
    throw new StopError(
      `${TOKEN} is not set. Create a token with "claude setup-token". See "Unattended runs" in README.md.`,
      EXIT.usage,
    );
  }
  requireDocker();
  if (uncommittedChanges(folder) !== '') {
    report('warning: your uncommitted changes are not included in this run');
  }

  const image = options.image ?? (await buildImage(report));
  const name = `my-harness-${createRunId()}`;
  const box = { name, proxy: `${name}-proxy`, network: name };
  try {
    requireNotStopped(signal);
    startContainers(box, image, [...HOSTS, ...(config.hosts ?? [])]);
    await waitForProxy(box.proxy);
    copyProject(box.name, folder, commit);
    const code = await work(box.name, config, options);
    if (task === null) {
      report(code === 0 ? 'the checks passed in the container' : 'the checks failed in the container');
    } else {
      collect(box.name, folder, commit, config, code, report);
    }
    requireNotStopped(signal);
    return code;
  } finally {
    reportRefused(box.proxy, report);
    remove(box);
  }
}

function requireNotStopped(signal: AbortSignal): void {
  if (signal.aborted) throw stoppedByUser();
}

/** Builds the container's image. Docker reuses it as long as the harness does not change. */
export async function buildImage(report: (message: string) => void): Promise<string> {
  const root = fileURLToPath(new URL('..', import.meta.url));
  const image = 'my-harness';
  report('building the container (the first time takes a few minutes)');
  let output = '';
  const keep = (text: string) => (output += text);
  const file = path.join(root, 'container', 'Dockerfile');
  const code = await streamDocker(['build', '--tag', image, '--file', file, root], {
    onOutput: keep,
    onMessage: keep,
  });
  if (code !== 0) throw new Error(`the container could not be built:\n${output.slice(-3000)}`);
  return image;
}

function readConfig(folder: string, commit: string): Config {
  const text = readCommittedFile(folder, commit, CONFIG_FILE);
  if (text === undefined) {
    throw new StopError(`${CONFIG_FILE} is not committed. Commit it, then try again.`, EXIT.usage);
  }
  return parseConfig(text);
}

interface Box {
  name: string;
  proxy: string;
  network: string;
}

function startContainers({ name, proxy, network }: Box, image: string, hosts: string[]): void {
  // "internal" cuts the network off. "isolated" also hides the computer's own address in it.
  const isolated = 'com.docker.network.bridge.gateway_mode_ipv4=isolated';
  docker(['network', 'create', '--internal', '--opt', isolated, network]);

  const locked = ['--detach', '--init', '--cap-drop=ALL', '--security-opt=no-new-privileges'];
  docker([
    ...['run', ...locked, '--name', proxy, '--memory=256m', '--pids-limit=100'],
    ...[image, 'timeout', LIFETIME, 'node', '/opt/my-harness/dist/proxy.js', ...hosts],
  ]);
  docker(['network', 'connect', '--alias', 'proxy', network, proxy]);

  const address = `http://proxy:${String(PROXY_PORT)}`;
  const variables = {
    HTTPS_PROXY: address,
    https_proxy: address,
    NO_PROXY: 'localhost,127.0.0.1',
    // Lets Node's own fetch use the proxy.
    NODE_USE_ENV_PROXY: '1',
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    CI: 'true',
  };
  docker([
    ...['run', ...locked, '--name', name, '--network', network],
    ...['--memory=4g', '--pids-limit=2000', `--cpus=${String(chooseCpus())}`],
    ...Object.entries(variables).flatMap(([key, value]) => ['--env', `${key}=${value}`]),
    ...[image, 'sleep', LIFETIME],
  ]);
}

function chooseCpus(): number {
  return Math.min(4, Number(docker(['info', '--format', '{{.NCPU}}']).toString()));
}

async function waitForProxy(proxy: string): Promise<void> {
  for (let tries = 0; tries < 150; tries += 1) {
    if (docker(['logs', proxy]).toString().includes(PROXY_READY)) return;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error('the proxy of the container did not start');
}

/** Copies one commit, without the history and without files that are not committed. */
function copyProject(name: string, folder: string, commit: string): void {
  const copy = mkdtempSync(path.join(tmpdir(), 'my-harness-box-'));
  try {
    cloneCommit(folder, commit, copy);
    const { error, status, stdout, stderr } = spawnSync('tar', ['-cf', '-', '-C', copy, '.'], {
      maxBuffer: 1024 * 1024 * 1024,
      // Keeps macOS from adding its own files.
      env: { ...process.env, COPYFILE_DISABLE: '1' },
    });
    if (error) throw error;
    if (status !== 0) throw new Error(`tar failed: ${stderr.toString().trim()}`);
    docker(['exec', '--interactive', name, 'tar', '-xf', '-', '-C', PROJECT], stdout);
  } finally {
    rmSync(copy, { recursive: true, force: true });
  }
}

async function work(
  name: string,
  config: Config,
  { task, signal, onOutput, onMessage }: BoxOptions,
): Promise<ExitCode> {
  const command =
    task === null
      ? ['sh', '-c', 'sh -c "$1" && harness check', 'sh', config.setup]
      : ['harness', 'run', task, '--unattended'];
  // Only the name is given, so that the token is not in the arguments or in the container's settings.
  const token = task === null ? [] : ['--env', TOKEN];

  let timer: NodeJS.Timeout | undefined;
  const stop = () => {
    // Ends only the work and not the container, so that the logs can still be saved.
    const end = (kind: string) => {
      tryDocker(['exec', name, 'pkill', `-${kind}`, '-f', 'harness (run|check)']);
    };
    end('TERM');
    timer = setTimeout(() => {
      end('KILL');
    }, STOP_AFTER_MS);
  };
  signal.addEventListener('abort', stop);
  try {
    const code = await streamDocker(['exec', ...token, name, ...command], { onOutput, onMessage });
    return Object.values(EXIT).find((known) => known === code) ?? EXIT.failed;
  } finally {
    signal.removeEventListener('abort', stop);
    clearTimeout(timer);
  }
}

/** Saves the logs, and the branch or the unfinished changes. Trusts nothing in the container. */
function collect(
  name: string,
  folder: string,
  commit: string,
  config: Config,
  code: ExitCode,
  report: (message: string) => void,
): void {
  const inside = (...args: string[]) => docker(['exec', name, ...args]);
  const runs = `${PROJECT}/.harness/runs`;
  const id = tryText(() => inside('ls', runs));
  if (id === undefined || !isRunId(id)) {
    if (code === 0) throw new Error('the container returned no run');
    return;
  }

  excludeLocally(folder, '.harness/');
  const logs = path.join(folder, '.harness', 'box', id);
  mkdirSync(logs, { recursive: true });
  const save = (file: string, read: () => Buffer) => {
    try {
      writeFileSync(path.join(logs, file), read());
    } catch (error) {
      report(`warning: ${file} could not be saved: ${messageOf(error)}`);
    }
  };
  for (const file of inside('ls', `${runs}/${id}`).toString().split('\n')) {
    // Only plain names, because they become part of a path on this computer.
    if (/^\w[\w.-]*$/.test(file)) save(file, () => inside('cat', `${runs}/${id}/${file}`));
  }
  report(`log: ${logs}`);

  const branch = `harness/${id}`;
  if (code !== 0) {
    const worktree = `/home/node/.harness/worktrees/project/${id}`;
    save('unfinished.patch', () => {
      inside('git', '-C', worktree, 'add', '--all');
      return inside('git', '-C', worktree, 'diff', '--cached', '--binary', commit);
    });
    return;
  }

  const bundle = path.join(logs, 'branch.bundle');
  const range = `${commit}..refs/heads/${branch}`;
  try {
    writeFileSync(bundle, inside('git', '-C', PROJECT, 'bundle', 'create', '--quiet', '-', range));
    importBranch(folder, bundle, branch, commit, (files) => {
      const found = findProtected(files, config.protected);
      if (found.length > 0) {
        throw new StopError(`the container changed protected files: ${found.join(', ')}`, EXIT.failed);
      }
    });
  } finally {
    rmSync(bundle, { force: true });
  }
  report(`the branch ${branch} is now in your project. Nothing was merged or pushed.`);
}

/** Shows which hosts were blocked, because a blocked host is often why a check failed. */
function reportRefused(proxy: string, report: (message: string) => void): void {
  const text = tryText(() => docker(['logs', proxy])) ?? '';
  const targets = text
    .split('\n')
    .filter((line) => line.startsWith(PROXY_REFUSED))
    .map((line) => line.slice(PROXY_REFUSED.length))
    // The harness itself asks for this one to test the proxy.
    .filter((target) => target !== 'example.com:443' && /^[\w.:/-]{1,200}$/.test(target));
  if (targets.length === 0) return;
  report(
    `blocked: ${[...new Set(targets)].slice(0, 20).join(', ')}\n` +
      `If the project needs a host, add it to "hosts" in ${CONFIG_FILE}.`,
  );
}

function remove({ name, proxy, network }: Box): void {
  tryDocker(['rm', '--force', '--volumes', name, proxy]);
  tryDocker(['network', 'rm', network]);
}

function tryText(read: () => Buffer): string | undefined {
  try {
    return read().toString().trim();
  } catch {
    return undefined;
  }
}

/** For cleaning up, where a part may already be gone. */
function tryDocker(args: string[]): void {
  tryText(() => docker(args));
}
