import { describe, expect, test } from 'vitest';
import { findOpenings, type Surroundings } from '../src/isolation.ts';

const locked: Surroundings = {
  marker: true,
  user: 1000,
  status: 'Name:\tnode\nCapPrm:\t0000000000000000\nCapEff:\t0000000000000000\nCapBnd:\t0000000000000000\nNoNewPrivs:\t1\n',
  directConnection: false,
  nameLookup: false,
  proxyAnswer: 'refused',
};

describe('findOpenings', () => {
  test('finds nothing in the locked container', () => {
    expect(findOpenings(locked)).toEqual([]);
  });

  test.each<[string, Partial<Surroundings>, string]>([
    ['outside the container', { marker: false }, 'not the harness container'],
    ['root', { user: 0 }, 'root'],
    ['an unknown user', { user: undefined }, 'root'],
    ['extra rights', { status: locked.status.replace('CapBnd:\t0', 'CapBnd:\t1') }, 'rights'],
    ['programs that can gain rights', { status: locked.status.replace('Privs:\t1', 'Privs:\t0') }, 'rights'],
    ['unknown rights', { status: '' }, 'rights'],
    ['a direct connection', { directConnection: true }, 'without the proxy'],
    ['name lookups', { nameLookup: true }, 'names'],
    ['a proxy that lets everything through', { proxyAnswer: 'connected' }, 'any host'],
    ['no proxy', { proxyAnswer: 'missing' }, 'proxy does not answer'],
  ])('reports %s', (_, change, message) => {
    const openings = findOpenings({ ...locked, ...change });
    expect(openings).toHaveLength(1);
    expect(openings[0]).toContain(message);
  });
});
