import { once } from 'node:events';
import { createServer, connect, type AddressInfo } from 'node:net';
import { afterEach, describe, expect, test } from 'vitest';
import { createProxy, isPublicAddress } from '../src/proxy.ts';

const closing: (() => void)[] = [];
afterEach(() => {
  for (const close of closing.splice(0)) close();
});

/** Starts a proxy that allows good.test, and a server that every name leads to. */
async function start(address = '127.0.0.1', isAllowedAddress = () => true) {
  const server = createServer((socket) => socket.end('hello from the server'));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const refused: string[] = [];
  const proxy = createProxy({
    hosts: ['good.test'],
    onRefused: (host) => refused.push(host),
    resolve: () => Promise.resolve(address),
    isAllowedAddress,
    port: (server.address() as AddressInfo).port,
  });
  proxy.listen(0, '127.0.0.1');
  await once(proxy, 'listening');
  closing.push(() => server.close(), () => proxy.close());

  const send = async (request: string) => {
    const socket = connect((proxy.address() as AddressInfo).port, '127.0.0.1');
    socket.write(request);
    let answer = '';
    socket.on('data', (data) => (answer += data.toString()));
    await once(socket, 'close');
    return answer;
  };
  return { send, refused };
}

describe('the proxy', () => {
  test('connects to an allowed host', async () => {
    const { send, refused } = await start();
    const answer = await send('CONNECT good.test:443 HTTP/1.1\r\n\r\n');
    expect(answer).toMatch(/^HTTP\/1\.1 200 /);
    expect(answer).toContain('hello from the server');
    expect(refused).toEqual([]);
  });

  test.each([
    'evil.test:443',
    'sub.good.test:443',
    'good.test.evil.test:443',
    'good.test:22',
    'good.test:80',
    '127.0.0.1:443',
    '[::1]:443',
    'good.test',
  ])('refuses %s', async (target) => {
    const { send, refused } = await start();
    const answer = await send(`CONNECT ${target} HTTP/1.1\r\n\r\n`);
    expect(answer).toMatch(/^HTTP\/1\.1 403 /);
    expect(answer).not.toContain('hello');
    expect(refused).toHaveLength(1);
  });

  test('ignores upper and lower case in the host', async () => {
    const { send } = await start();
    expect(await send('CONNECT GOOD.test:443 HTTP/1.1\r\n\r\n')).toContain('hello');
  });

  test('refuses plain HTTP, also for an allowed host', async () => {
    const { send, refused } = await start();
    const answer = await send('GET http://good.test/ HTTP/1.1\r\nHost: good.test\r\nConnection: close\r\n\r\n');
    expect(answer).toMatch(/^HTTP\/1\.1 403 /);
    expect(refused).toEqual(['http://good.test/']);
  });

  test('refuses an allowed name that leads to a private address', async () => {
    const { send, refused } = await start('127.0.0.1', () => false);
    expect(await send('CONNECT good.test:443 HTTP/1.1\r\n\r\n')).toMatch(/^HTTP\/1\.1 403 /);
    expect(refused).toEqual(['good.test:443']);
  });
});

test.each([
  ['127.0.0.1', false],
  ['10.1.2.3', false],
  ['172.17.0.1', false],
  ['192.168.65.254', false],
  ['169.254.169.254', false],
  ['100.64.0.1', false],
  ['0.0.0.0', false],
  ['224.0.0.1', false],
  ['::1', false],
  ['160.79.104.10', true],
  ['172.32.0.1', true],
])('%s is public: %s', (address, expected) => {
  expect(isPublicAddress(address)).toBe(expected);
});
