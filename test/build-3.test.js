import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DomainError } from '../src/domain/errors.js';
import {
  ALLOWED_TRANSITIONS,
  BOOKING_STATES,
  FINAL_STATES,
  assertTransition,
  canTransition,
} from '../src/domain/bookingStateMachine.js';
import { Router } from '../src/http/router.js';
import { createAppServer } from '../src/http/app.js';
import { loadConfig } from '../src/config.js';

const ALL_STATES = [
  BOOKING_STATES.PENDING,
  BOOKING_STATES.PAID,
  BOOKING_STATES.CANCELLED,
  BOOKING_STATES.REFUNDED,
  BOOKING_STATES.CHECKED_IN,
];

const EXPECTED_ALLOWED = new Set([
  'pending->paid',
  'pending->cancelled',
  'paid->checked_in',
  'paid->refunded',
  'paid->cancelled',
]);

async function withServer(options, fn) {
  const server = createAppServer(options);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    await fn(baseUrl);
  } finally {
    await new Promise((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
  }
}

function rawHttpGet(baseUrl, rawPath) {
  const { hostname, port } = new URL(baseUrl);
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname, port, path: rawPath, method: 'GET' }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        body += chunk;
      });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

// ─────────────────────────────────────────────────────────────
// Booking State Machine
// ─────────────────────────────────────────────────────────────

test('bookingStateMachine exposes expected states and final states as data', () => {
  assert.deepEqual(Object.values(BOOKING_STATES).sort(), [...ALL_STATES].sort());
  assert.deepEqual([...FINAL_STATES].sort(), ['cancelled', 'checked_in', 'refunded']);
  assert.equal(ALLOWED_TRANSITIONS.size, 5);
});

test('bookingStateMachine allows every valid transition and rejects every illegal transition', () => {
  for (const from of ALL_STATES) {
    for (const to of ALL_STATES) {
      const key = `${from}->${to}`;
      const shouldBeAllowed = EXPECTED_ALLOWED.has(key);

      assert.equal(canTransition(from, to), shouldBeAllowed, `canTransition(${from}, ${to})`);

      if (shouldBeAllowed) {
        assert.doesNotThrow(() => assertTransition(from, to));
      } else {
        assert.throws(
          () => assertTransition(from, to),
          (error) => error instanceof DomainError && error.code === 'INVALID_TRANSITION',
          `Expected INVALID_TRANSITION for ${key}`,
        );
      }
    }
  }
});

test('bookingStateMachine rejects unknown states with INVALID_TRANSITION', () => {
  assert.equal(canTransition('expired', 'paid'), false);
  assert.equal(canTransition('pending', 'unknown'), false);
  assert.throws(
    () => assertTransition('expired', 'paid'),
    (error) => error instanceof DomainError && error.code === 'INVALID_TRANSITION',
  );
});

// ─────────────────────────────────────────────────────────────
// Router
// ─────────────────────────────────────────────────────────────

test('Router matches exact paths and extracts :params', () => {
  const router = new Router();
  const healthHandler = () => ({ status: 200 });
  const tierHandler = () => ({ status: 200 });

  router.get('/health', healthHandler);
  router.post('/api/events/:eventId/tiers/:tierId', tierHandler);

  const healthMatch = router.match('GET', '/health');
  assert.equal(healthMatch.handler, healthHandler);
  assert.deepEqual(healthMatch.params, {});

  const tierMatch = router.match('POST', '/api/events/evt-1/tiers/tier%20vip');
  assert.equal(tierMatch.handler, tierHandler);
  assert.deepEqual(tierMatch.params, { eventId: 'evt-1', tierId: 'tier vip' });
});

test('Router enforces HTTP method, exact segment boundaries, and literal dots', () => {
  const router = new Router();
  router.get('/api/events/:id', () => ({}));
  router.get('/api/v1.0/status', () => ({}));

  assert.equal(router.match('POST', '/api/events/123'), null);
  assert.equal(router.match('GET', '/api/events/123/extra'), null);
  assert.equal(router.match('GET', '/api/events/'), null);
  assert.ok(router.match('GET', '/api/v1.0/status'));
  assert.equal(router.match('GET', '/api/v1X0/status'), null);
});

test('Router rejects malformed URL encoding in params with INVALID_PATH', () => {
  const router = new Router();
  router.get('/api/events/:id', () => ({}));

  assert.throws(
    () => router.match('GET', '/api/events/%E0%A4%A'),
    (error) => error instanceof DomainError && error.code === 'INVALID_PATH',
  );
});

// ─────────────────────────────────────────────────────────────
// Config
// ─────────────────────────────────────────────────────────────

test('loadConfig defaults PORT to 3000 and validates custom PORT', () => {
  assert.equal(loadConfig({}).port, 3000);
  assert.equal(loadConfig({ PORT: '4567' }).port, 4567);
  assert.throws(() => loadConfig({ PORT: 'not-a-port' }), RangeError);
  assert.throws(() => loadConfig({ PORT: '70000' }), RangeError);
});

// ─────────────────────────────────────────────────────────────
// HTTP App Server
// ─────────────────────────────────────────────────────────────

test('GET /health returns 200 {"status":"ok"} over a real HTTP request', async () => {
  await withServer({}, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/health`);
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type') ?? '', /application\/json/);
    assert.deepEqual(await response.json(), { status: 'ok' });
  });
});

test('Unknown /api paths return JSON 404 with standard error shape', async () => {
  await withServer({}, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/does-not-exist`);
    assert.equal(response.status, 404);
    const data = await response.json();
    assert.deepEqual(Object.keys(data), ['error']);
    assert.deepEqual(Object.keys(data.error).sort(), ['code', 'message']);
    assert.equal(data.error.code, 'NOT_FOUND');
  });
});

test('Malformed JSON returns JSON 400 with standard error shape', async () => {
  const router = new Router();
  router.post('/api/echo', ({ body }) => ({ status: 200, body }));

  await withServer({ router }, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/echo`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{"broken": ',
    });
    assert.equal(response.status, 400);
    const data = await response.json();
    assert.deepEqual(Object.keys(data), ['error']);
    assert.deepEqual(Object.keys(data.error).sort(), ['code', 'message']);
    assert.equal(data.error.code, 'INVALID_JSON');
  });
});

test('Unhandled errors return JSON 500 without leaking stack traces', async () => {
  const router = new Router();
  router.get('/api/crash', () => {
    throw new Error('Secret database password crashed here');
  });

  await withServer({ router }, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/crash`);
    assert.equal(response.status, 500);
    const text = await response.text();
    assert.equal(text.includes('Secret database password'), false);
    assert.equal(text.includes('at '), false);
    const data = JSON.parse(text);
    assert.deepEqual(data, {
      error: {
        code: 'INTERNAL_ERROR',
        message: 'An unexpected error occurred',
      },
    });
  });
});

test('Static file server serves public/index.html and blocks path traversal', async () => {
  const tempDir = await mkdtemp(join(tmpdir(), 'iivent-public-'));
  await writeFile(join(tempDir, 'index.html'), '<h1>iivent</h1>', 'utf8');

  try {
    await withServer({ publicDirectory: tempDir }, async (baseUrl) => {
      const okRes = await fetch(`${baseUrl}/`);
      assert.equal(okRes.status, 200);
      assert.equal(await okRes.text(), '<h1>iivent</h1>');

      for (const badPath of ['/../package.json', '/%2e%2e/package.json', '/..%5cpackage.json']) {
        const res = await rawHttpGet(baseUrl, badPath);
        assert.equal(res.status, 404, `Expected 404 for traversal path ${badPath}`);
        const data = JSON.parse(res.body);
        assert.equal(data.error.code, 'NOT_FOUND');
      }
    });
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
});

