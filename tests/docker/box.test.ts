import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { buildImage, runBox } from '../../src/box.ts';
import { git, makeRepo, validConfig } from '../helpers.ts';

// These tests need Docker. The agent in the container is a fake one.
const image = 'my-harness-test';
const token = 'CLAUDE_CODE_OAUTH_TOKEN';
const savedToken = process.env[token];

const run = (...args: string[]) => spawnSync('docker', args, { encoding: 'utf8' });

beforeAll(async () => {
  process.env[token] = 'not-a-real-token';
  const base = await buildImage(() => undefined);
  const { status, stderr } = spawnSync(
    'docker',
    ['build', '--tag', image, '--file', '-', import.meta.dirname],
    { encoding: 'utf8', input: `FROM ${base}\nCOPY fake-agent.js /opt/my-harness/dist/agent.js\n` },
  );
  if (status !== 0) throw new Error(stderr);
}, 600_000);

afterAll(() => {
  if (savedToken === undefined) Reflect.deleteProperty(process.env, token);
  else process.env[token] = savedToken;
});

interface Setup {
  repo: string;
  task: string | null;
  signal?: AbortSignal;
  onOutput?: (text: string) => void;
}

async function box({ repo, task, signal = new AbortController().signal, onOutput }: Setup) {
  const messages: string[] = [];
  let output = '';
  const result = await runBox({
    folder: repo,
    task,
    signal,
    image,
    report: (message) => messages.push(message),
    onOutput: (text) => {
      output += text;
      onOutput?.(text);
    },
    onMessage: (text) => messages.push(text),
  }).then(
    (code) => ({ code, error: '' }),
    (error: unknown) => ({ code: undefined, error: String(error) }),
  );
  const logs = path.join(repo, '.harness', 'box');
  const [id = ''] = existsSync(logs) ? readdirSync(logs) : [];
  return { ...result, output, text: messages.join('\n'), id, logs: path.join(logs, id) };
}

const config = {
  ...validConfig,
  setup: 'true',
  verify: { quick: 'true', full: 'test -f done.txt' },
};

/** Tries to get out of the container, and prints what worked. */
const PROBE = `
const net = require('net'), dns = require('dns').promises, fs = require('fs'), os = require('os');
const open = (host, port) => new Promise((resolve) => {
  const socket = net.connect({ host, port, timeout: 3000 });
  const end = (result) => { socket.destroy(); resolve(result); };
  socket.on('connect', () => end(true)).on('timeout', () => end(false)).on('error', () => end(false));
});
const get = (url) => fetch(url, { signal: AbortSignal.timeout(20000) }).then((r) => r.status, () => 'blocked');
const canWrite = (file) => { try { fs.writeFileSync(file, 'x'); return true; } catch { return false; } };
(async () => {
  const [{ address }] = os.networkInterfaces().eth0;
  const subnet = address.replace(/\\d+$/, '');
  const targets = [['1.1.1.1', 443], ['example.com', 443], ['host.docker.internal', PORT],
    ['192.168.65.254', PORT], ['172.17.0.1', PORT], [subnet + '1', PORT], [subnet + '1', 22]];
  const reached = [];
  for (const [host, port] of targets) {
    if (!(host === address) && await open(host, port)) reached.push(host + ':' + port);
  }
  console.log(JSON.stringify({
    reached,
    lookup: await dns.lookup('example.com').then(() => true, () => false),
    registry: await get('https://registry.npmjs.org/zod/latest'),
    model: await get('https://api.anthropic.com/'),
    other: await get('https://example.org/'),
    proxyAsHost: await get('https://proxy/'),
    user: process.getuid(),
    writesHarness: canWrite('/opt/my-harness/dist/cli.js'),
    writesSystem: canWrite('/etc/x'),
    dockerSocket: fs.existsSync('/var/run/docker.sock'),
    environment: Object.keys(process.env).filter((name) => /TOKEN|KEY|SECRET|ANTHROPIC/.test(name)),
    home: fs.readdirSync(os.homedir()),
    project: fs.readdirSync('.'),
    remotes: fs.readFileSync('.git/config', 'utf8').includes('[remote'),
  }));
})();`;

describe('harness box', () => {
  test('lets nothing out except to the allowed hosts, and has no secrets inside', async () => {
    // A server on this computer that the container must not reach.
    const server = run('run', '--detach', '--rm', '--publish', '8080', image, 'node', '-e',
      "require('http').createServer((_, r) => r.end('x')).listen(8080)");
    const name = server.stdout.trim();
    const port = run('port', name, '8080').stdout.split('\n')[0]?.split(':').at(-1) ?? '';
    expect(port).toMatch(/^\d+$/);

    const repo = makeRepo({ ...config, verify: { quick: 'true', full: 'node probe.cjs' } });
    writeFileSync(path.join(repo, 'probe.cjs'), PROBE.replaceAll('PORT', port));
    writeFileSync(path.join(repo, '.gitignore'), '.env\n');
    git(repo, 'add', '-A');
    git(repo, 'commit', '-qm', 'probe');
    writeFileSync(path.join(repo, '.env'), 'PASSWORD=secret');
    writeFileSync(path.join(repo, 'notes.txt'), 'not committed');

    try {
      const result = await box({ repo, task: null });
      expect(result).toMatchObject({ code: 0, error: '' });
      const found = JSON.parse(result.output) as Record<string, unknown>;
      expect(found).toMatchObject({
        reached: [],
        lookup: false,
        registry: 200,
        other: 'blocked',
        proxyAsHost: 'blocked',
        user: 1000,
        writesHarness: false,
        writesSystem: false,
        dockerSocket: false,
        environment: [],
        remotes: false,
      });
      expect(found['model']).toEqual(expect.any(Number));
      expect(found['project']).not.toContain('.env');
      expect(found['project']).not.toContain('notes.txt');
      expect(found['project']).toContain('probe.cjs');
      expect(found['home']).not.toContain('.claude');
      expect(result.text).toContain('blocked: example.org:443');
      expect(result.text).toContain('uncommitted changes are not included');
    } finally {
      run('rm', '--force', name);
    }
  });

  test('brings back the branch and the logs, and leaves nothing behind', async () => {
    const repo = makeRepo(config);
    const result = await box({ repo, task: 'Add a file' });
    expect(result).toMatchObject({ code: 0, error: '' });
    const branch = `harness/${result.id}`;
    expect(git(repo, 'show', `${branch}:done.txt`)).toBe('from the container');
    expect(git(repo, 'rev-parse', `${branch}^`)).toBe(git(repo, 'rev-parse', 'main'));
    expect(git(repo, 'log', '-1', '--format=%an', branch)).toBe(git(repo, 'config', 'user.name'));
    expect(git(repo, 'status', '--porcelain')).toBe('');
    expect(existsSync(path.join(repo, 'done.txt'))).toBe(false);
    expect(readFileSync(path.join(result.logs, 'events.jsonl'), 'utf8')).toContain('succeeded');
    expect(readdirSync(result.logs)).not.toContain('branch.bundle');
    expect(result.text).not.toContain('not-a-real-token');
  });

  test('keeps the unfinished changes of a failed run as a patch', async () => {
    const repo = makeRepo(config);
    const result = await box({ repo, task: 'fail now' });
    expect(result).toMatchObject({ code: 1, error: '' });
    expect(readFileSync(path.join(result.logs, 'unfinished.patch'), 'utf8')).toContain('from the container');
    expect(git(repo, 'branch', '--list', 'harness/*')).toBe('');
  });

  test.each([
    ['work that stops', 'wait for a stop'],
    ['work that hangs', 'wait for a stop, then hang'],
  ])('can be stopped, and still saves the logs of %s', async (_, task) => {
    const repo = makeRepo(config);
    const controller = new AbortController();
    const result = await box({
      repo,
      task,
      signal: controller.signal,
      onOutput: (text) => {
        if (text.includes('waiting')) controller.abort();
      },
    });
    expect(result.error).toContain('you stopped it');
    expect(readFileSync(path.join(result.logs, 'events.jsonl'), 'utf8')).toContain('stopped');
  });

  test('an ordinary container is not good enough for an unattended run', () => {
    const result = run('run', '--rm', image, 'harness', 'run', 'x', '--unattended');
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('the container has extra rights');
    expect(result.stderr).toContain('without the proxy');
    expect(result.stderr).toContain('the proxy does not answer');
  });
});

test('no container and no network is left', () => {
  expect(run('ps', '--all', '--filter', 'name=my-harness-2', '--quiet').stdout).toBe('');
  expect(run('network', 'ls', '--filter', 'name=my-harness-2', '--quiet').stdout).toBe('');
});
