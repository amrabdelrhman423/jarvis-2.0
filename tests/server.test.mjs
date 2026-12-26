import http from 'node:http';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createAppServer } from '../server/server.mjs';

function rawGetStatus(port, pathStr) {
  return new Promise((resolve, reject) => {
    const req = http.get({ host: '127.0.0.1', port, path: pathStr }, (res) => {
      res.resume();
      res.on('end', () => resolve(res.statusCode));
    });
    req.on('error', reject);
  });
}

test('server serves index.html, /api/metrics JSON, and blocks path traversal', async () => {
  const server = createAppServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const homeRes = await fetch(`${baseUrl}/`);
    assert.equal(homeRes.status, 200);
    assert.match(homeRes.headers.get('content-type') || '', /text\/html/i);
    const html = await homeRes.text();
    assert.match(html, /Jarvis 2\.0/);

    const metricsRes = await fetch(`${baseUrl}/api/metrics`);
    assert.equal(metricsRes.status, 200);
    assert.match(metricsRes.headers.get('content-type') || '', /application\/json/i);
    const metrics = await metricsRes.json();
    assert.equal(typeof metrics.cpu, 'number');
    assert.equal(typeof metrics.mem, 'number');
    assert.equal(typeof metrics.uptime, 'number');

    const dotStatus = await rawGetStatus(port, '/.env');
    assert.equal(dotStatus, 403);

    const traversalStatus = await rawGetStatus(port, '/%2e%2e/package.json');
    assert.ok(traversalStatus === 403 || traversalStatus === 404);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
