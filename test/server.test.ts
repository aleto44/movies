import { test } from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { openMemory } from '../src/db.ts';
import { makeServer } from '../src/server.ts';

test('a malformed address gets a 400, and the server keeps running', { timeout: 5000 }, async (t) => {
  const server = makeServer({ db: openMemory(), tmdb: {} as any, web: '/nowhere', roku: '' });
  t.after(() => { server.closeAllConnections(); server.close(); });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const get = (path: string) => new Promise<number>((resolve, reject) => {
    request({ port: (server.address() as AddressInfo).port, host: '127.0.0.1', path, agent: false }, (res) => { res.resume(); resolve(res.statusCode!); }).on('error', reject).end();
  });
  assert.equal(await get('//'), 400);
  assert.equal(await get('/api/ping'), 200);
});
