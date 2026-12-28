import { lookup } from 'node:dns/promises';
import { existsSync, readFileSync } from 'node:fs';
import { request } from 'node:http';
import { connect } from 'node:net';
import { EXIT, StopError } from './exit.ts';

const MARKER = '/etc/my-harness-container';
const TIMEOUT_MS = 3000;

/** What the harness found out about the place it runs in. */
export interface Surroundings {
  marker: boolean;
  user: number | undefined;
  /** Linux's description of this process, with its rights. */
  status: string;
  /** True if a connection to the internet works without the proxy. */
  directConnection: boolean;
  /** True if names can be looked up. Lookups can carry data out. */
  nameLookup: boolean;
  /** How the proxy answered for a host that is not allowed. */
  proxyAnswer: 'refused' | 'connected' | 'missing';
}

/** Unattended work is allowed only where the user, the rights and the network are limited. */
export async function requireIsolation(): Promise<void> {
  const openings = findOpenings(await explore());
  if (openings.length === 0) return;
  throw new StopError(
    `Unattended runs work only in the locked container:\n  ${openings.join('\n  ')}\n` +
      'Use this instead: harness box "<task>"',
    EXIT.usage,
  );
}

export function findOpenings(found: Surroundings): string[] {
  if (!found.marker) return ['this is not the harness container'];
  const problems: [boolean, string][] = [
    [found.user === undefined || found.user === 0, 'the user is root'],
    [!hasNoRights(found.status), 'the container has extra rights'],
    [found.directConnection, 'the internet can be reached without the proxy'],
    [found.nameLookup, 'the network looks up names of other hosts'],
    [found.proxyAnswer === 'connected', 'the proxy connects to any host'],
    [found.proxyAnswer === 'missing', 'the proxy does not answer'],
  ];
  return problems.filter(([open]) => open).map(([, message]) => message);
}

function hasNoRights(status: string): boolean {
  const none = (name: string) => new RegExp(`^${name}:\\s+0+$`, 'm').test(status);
  return none('CapPrm') && none('CapEff') && none('CapBnd') && /^NoNewPrivs:\s+1$/m.test(status);
}

async function explore(): Promise<Surroundings> {
  const marker = process.platform === 'linux' && existsSync(MARKER);
  // Outside the container, the rest does not matter.
  const [directConnection, nameLookup, proxyAnswer] = marker
    ? await Promise.all([canConnect('1.1.1.1'), canLookUp('example.com'), askProxy('example.com')])
    : [true, true, 'missing' as const];
  return {
    marker,
    user: process.getuid?.(),
    status: marker ? readFileSync('/proc/self/status', 'utf8') : '',
    directConnection,
    nameLookup,
    proxyAnswer,
  };
}

function canConnect(address: string): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect({ host: address, port: 443, timeout: TIMEOUT_MS });
    const finish = (connected: boolean) => {
      socket.destroy();
      resolve(connected);
    };
    socket.on('connect', () => {
      finish(true);
    });
    socket.on('timeout', () => {
      finish(false);
    });
    socket.on('error', () => {
      finish(false);
    });
  });
}

function canLookUp(host: string): Promise<boolean> {
  return lookup(host).then(
    () => true,
    () => false,
  );
}

function askProxy(host: string): Promise<Surroundings['proxyAnswer']> {
  const proxy = URL.parse(process.env['HTTPS_PROXY'] ?? '');
  if (proxy === null) return Promise.resolve('missing');
  return new Promise((resolve) => {
    const asking = request({
      host: proxy.hostname,
      port: proxy.port,
      method: 'CONNECT',
      path: `${host}:443`,
      timeout: TIMEOUT_MS,
    });
    asking.on('connect', ({ statusCode }, socket) => {
      socket.destroy();
      resolve(statusCode === 403 ? 'refused' : 'connected');
    });
    asking.on('timeout', () => asking.destroy());
    asking.on('close', () => {
      resolve('missing');
    });
    asking.on('error', () => {
      resolve('missing');
    });
    asking.end();
  });
}
