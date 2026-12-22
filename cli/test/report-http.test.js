/**
 * @covers cli/src/report-http.js
 *
 * The report server's JSON answers: gzip for a client that accepts it, and the
 * `Server-Timing` header that says where the time went.
 */
import { describe, it } from 'node:test';
import { strict as assert } from 'node:assert';
import http from 'node:http';
import { once } from 'node:events';
import { gunzipSync } from 'node:zlib';

import { sendJson, setServerTiming, timed } from '../src/report-http.js';

const LARGE = { rows: Array.from({ length: 200 }, (_, i) => ({ id: i, name: 'Alquiler año' })) };

/** Runs `handler` on a real server and returns the raw answer (http.request never decompresses). */
async function request(handler, headers = {}) {
  const server = http.createServer(handler).listen(0);
  await once(server, 'listening');
  try {
    const req = http.get({ port: server.address().port, headers, agent: false });
    const [res] = await once(req, 'response');
    const chunks = [];
    for await (const chunk of res) chunks.push(chunk);
    return { status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) };
  } finally {
    server.close();
  }
}

describe('sendJson', () => {
  it('compresses a large body when gzip is accepted', async () => {
    const res = await request((req, r) => sendJson(r, 200, LARGE), { 'Accept-Encoding': 'gzip, deflate, br, zstd' });
    assert.equal(res.status, 200);
    assert.equal(res.headers['content-type'], 'application/json');
    assert.equal(res.headers['content-encoding'], 'gzip');
    assert.equal(res.headers.vary, 'Accept-Encoding');
    const plain = gunzipSync(res.body);
    assert.deepEqual(JSON.parse(plain), LARGE);
    assert.ok(res.body.length < plain.length / 2);
  });

  it('sends plain JSON without Accept-Encoding, with gzip;q=0, or under 1 KB', async () => {
    const cases = [
      [LARGE, {}],
      [LARGE, { 'Accept-Encoding': 'br, gzip;q=0' }],
      [LARGE, { 'Accept-Encoding': 'gzip; q=0.000' }],
      [{ error: 'NOPE' }, { 'Accept-Encoding': 'gzip' }],
    ];
    for (const [data, headers] of cases) {
      const res = await request((req, r) => sendJson(r, 403, data), headers);
      assert.equal(res.status, 403);
      assert.equal(res.headers['content-encoding'], undefined);
      assert.equal(res.headers.vary, 'Accept-Encoding');
      assert.deepEqual(JSON.parse(res.body), data);
    }
  });

  it('writes Server-Timing with serialize only when timings has marks', async () => {
    const without = await request((req, r) => sendJson(r, 200, LARGE));
    assert.equal(without.headers['server-timing'], undefined);
    const withMarks = await request((req, r) => sendJson(r, 200, LARGE, { auth: 12.34, sql: 100 }));
    assert.match(withMarks.headers['server-timing'], /^auth;dur=12\.3, sql;dur=100\.0, serialize;dur=\d+\.\d$/);
  });

  it('does not write when the client left while compressing', async () => {
    const server = http.createServer().listen(0);
    await once(server, 'listening');
    const req = http.get({ port: server.address().port, headers: { 'Accept-Encoding': 'gzip' }, agent: false });
    req.on('error', () => {});
    const [incoming, res] = await once(server, 'request');
    const sent = sendJson(res, 200, LARGE);
    incoming.socket.destroy();
    await sent;
    assert.equal(res.headersSent, false);
    server.close();
  });
});

describe('timed and setServerTiming', () => {
  it('adds up the same mark, also when the work throws', async () => {
    const timings = { sql: 1000 };
    assert.equal(await timed(timings, 'sql', async () => 'rows'), 'rows');
    assert.ok(timings.sql >= 1000);
    await assert.rejects(timed(timings, 'auth', async () => { throw new Error('refused'); }), /refused/);
    assert.equal(typeof timings.auth, 'number');
  });

  it('runs the work without timings, and sets no header without marks', async () => {
    assert.equal(await timed(undefined, 'sql', () => 1), 1);
    const set = [];
    setServerTiming({ setHeader: (...a) => set.push(a) }, {});
    assert.deepEqual(set, []);
  });
});
