import { lookup } from 'node:dns/promises';
import { createServer, type Server } from 'node:http';
import { BlockList, connect, isIPv4, type Socket } from 'node:net';

export const PROXY_PORT = 8080;
export const PROXY_READY = 'proxy ready';
export const PROXY_REFUSED = 'refused ';

export interface ProxyOptions {
  /** The only hosts that can be reached, by their full names. */
  hosts: string[];
  onRefused: (target: string) => void;
  resolve?: (host: string) => Promise<string>;
  isAllowedAddress?: (address: string) => boolean;
  port?: number;
}

/** A proxy that opens encrypted connections to a few hosts and refuses everything else. */
export function createProxy({
  hosts,
  onRefused,
  resolve = async (host) => (await lookup(host, { family: 4 })).address,
  isAllowedAddress = isPublicAddress,
  port = 443,
}: ProxyOptions): Server {
  const server = createServer((request, response) => {
    onRefused(request.url ?? '');
    response.writeHead(403).end();
  });

  server.on('connect', (request, client: Socket, head: Buffer) => {
    // A connection that breaks must not end the proxy.
    client.on('error', () => client.destroy());
    const target = request.url ?? '';
    const answer = (status: string) => client.end(`HTTP/1.1 ${status}\r\n\r\n`);
    const refuse = () => {
      onRefused(target);
      answer('403 Forbidden');
    };

    const [, host = ''] = /^([^:]+):443$/.exec(target.toLowerCase()) ?? [];
    if (!hosts.includes(host)) {
      refuse();
      return;
    }
    resolve(host).then(
      (address) => {
        // Otherwise a name could lead to the computer itself or to its network.
        if (!isAllowedAddress(address)) {
          refuse();
          return;
        }
        const upstream = connect(port, address, () => {
          client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
          upstream.write(head);
          upstream.pipe(client);
          client.pipe(upstream);
        });
        upstream.on('error', () => client.destroy());
        client.on('close', () => upstream.destroy());
      },
      () => answer('502 Bad Gateway'),
    );
  });
  return server;
}

const privateAddresses = new BlockList();
for (const [network, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['224.0.0.0', 3],
] as const) {
  privateAddresses.addSubnet(network, prefix);
}

export function isPublicAddress(address: string): boolean {
  return isIPv4(address) && !privateAddresses.check(address);
}

// The proxy's container runs this file with the allowed hosts as arguments.
if (import.meta.main) {
  createProxy({
    hosts: process.argv.slice(2),
    onRefused: (target) => {
      console.log(`${PROXY_REFUSED}${target}`);
    },
  }).listen(PROXY_PORT, () => {
    console.log(PROXY_READY);
  });
}
