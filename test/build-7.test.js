import test from 'node:test';
import assert from 'node:assert/strict';
import { config } from '../src/config.js';
import { createAppServer } from '../src/http/app.js';
import { hashPassword, verifyPassword } from '../src/lib/password.js';
import { signToken, verifyToken } from '../src/lib/token.js';

async function withServer(options, fn) {
  if (typeof options === 'function') {
    fn = options;
    options = {};
  }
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

async function requestJson(baseUrl, path, { method = 'GET', token, headers = {}, body } = {}) {
  const reqHeaders = { ...headers };
  if (token) reqHeaders.authorization = `Bearer ${token}`;
  if (body !== undefined) reqHeaders['content-type'] = 'application/json';

  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: reqHeaders,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  return { status: response.status, data: await response.json() };
}

test('password hashing uses unique random salts and constant-time verification', () => {
  const h1 = hashPassword('super-secret-123');
  const h2 = hashPassword('super-secret-123');
  assert.notEqual(h1, h2);
  assert.equal(verifyPassword('super-secret-123', h1), true);
  assert.equal(verifyPassword('wrong-password', h1), false);
  assert.equal(verifyPassword('super-secret-123', 'malformed-hash'), false);
});

test('token verification enforces HS256, signature integrity, and expiry', () => {
  let nowMs = Date.parse('2026-12-30T10:00:00Z');
  const now = () => new Date(nowMs);
  const secret = 'unit-test-secret';

  const token = signToken({ sub: 'u1', role: 'attendee' }, { secret, expiresInSeconds: 60, now });
  const payload = verifyToken(token, { secret, now });
  assert.equal(payload.sub, 'u1');
  assert.equal(payload.role, 'attendee');

  // Reject alg: none
  const noneHeader = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
  const [, payloadPart, sigPart] = token.split('.');
  assert.throws(
    () => verifyToken(`${noneHeader}.${payloadPart}.${sigPart}`, { secret, now }),
    (err) => err.code === 'UNAUTHENTICATED',
  );

  // Reject tampered signature
  assert.throws(
    () => verifyToken(`${token}tamper`, { secret, now }),
    (err) => err.code === 'UNAUTHENTICATED',
  );

  // Reject expired token
  nowMs += 61 * 1000;
  assert.throws(
    () => verifyToken(token, { secret, now }),
    (err) => err.code === 'UNAUTHENTICATED',
  );
});

test('S01 signup, login, duplicate email, invalid credentials, and bad/missing token rejection', async () => {
  await withServer(async (baseUrl) => {
    const shortPw = await requestJson(baseUrl, '/api/auth/signup', {
      method: 'POST',
      body: { email: 'short@test.local', password: '123', name: 'Short' },
    });
    assert.equal(shortPw.status, 400);
    assert.equal(shortPw.data.error.code, 'VALIDATION');

    const signup = await requestJson(baseUrl, '/api/auth/signup', {
      method: 'POST',
      body: { email: 'ada@test.local', password: 'password123', name: 'Ada', role: 'attendee' },
    });
    assert.equal(signup.status, 201);
    assert.ok(signup.data.token);
    assert.equal(signup.data.user.password, undefined);
    assert.equal(signup.data.user.passwordHash, undefined);

    const dup = await requestJson(baseUrl, '/api/auth/signup', {
      method: 'POST',
      body: { email: 'ada@test.local', password: 'password123', name: 'Ada 2' },
    });
    assert.equal(dup.status, 409);
    assert.equal(dup.data.error.code, 'EMAIL_TAKEN');

    const badEmail = await requestJson(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { email: 'nobody@test.local', password: 'password123' },
    });
    const badPw = await requestJson(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { email: 'ada@test.local', password: 'wrong-password' },
    });
    assert.equal(badEmail.status, 401);
    assert.equal(badPw.status, 401);
    assert.equal(badEmail.data.error.code, 'INVALID_CREDENTIALS');
    assert.equal(badPw.data.error.code, 'INVALID_CREDENTIALS');
    assert.equal(badEmail.data.error.message, badPw.data.error.message);

    const login = await requestJson(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { email: 'ada@test.local', password: 'password123' },
    });
    assert.equal(login.status, 200);
    assert.ok(login.data.token);

    const me = await requestJson(baseUrl, '/api/auth/me', { token: login.data.token });
    assert.equal(me.status, 200);
    assert.equal(me.data.user.email, 'ada@test.local');

    // Missing token / x-user-id-only header rejected with 401
    const noToken = await requestJson(baseUrl, '/api/auth/me', {
      headers: { 'x-user-id': signup.data.user.id },
    });
    assert.equal(noToken.status, 401);
    assert.equal(noToken.data.error.code, 'UNAUTHENTICATED');

    const badToken = await requestJson(baseUrl, '/api/auth/me', { token: 'invalid.token.here' });
    assert.equal(badToken.status, 401);
    assert.equal(badToken.data.error.code, 'UNAUTHENTICATED');
  });
});

test('S13 enforces role checks and cross-user isolation for bookings and organizer events', async () => {
  await withServer(async (baseUrl) => {
    const orgA = (
      await requestJson(baseUrl, '/api/auth/signup', {
        method: 'POST',
        body: { email: 'orgA@test.local', password: 'password123', name: 'Org A', role: 'organizer' },
      })
    ).data;
    const orgB = (
      await requestJson(baseUrl, '/api/auth/signup', {
        method: 'POST',
        body: { email: 'orgB@test.local', password: 'password123', name: 'Org B', role: 'organizer' },
      })
    ).data;
    const attA = (
      await requestJson(baseUrl, '/api/auth/signup', {
        method: 'POST',
        body: { email: 'attA@test.local', password: 'password123', name: 'Att A', role: 'attendee' },
      })
    ).data;
    const attB = (
      await requestJson(baseUrl, '/api/auth/signup', {
        method: 'POST',
        body: { email: 'attB@test.local', password: 'password123', name: 'Att B', role: 'attendee' },
      })
    ).data;

    // Attendee cannot create an event (403)
    const forbiddenCreate = await requestJson(baseUrl, '/api/events', {
      method: 'POST',
      token: attA.token,
      body: { title: 'Nope', city: 'Lagos', startsAt: '2026-12-30T18:00:00Z' },
    });
    assert.equal(forbiddenCreate.status, 403);
    assert.equal(forbiddenCreate.data.error.code, 'FORBIDDEN');

    // Organizer A creates event, adds tier, publishes
    const ev = await requestJson(baseUrl, '/api/events', {
      method: 'POST',
      token: orgA.token,
      body: { title: 'Org A Event', city: 'Lagos', venue: 'Hub', startsAt: '2026-12-30T18:00:00Z' },
    });
    const eventId = ev.data.event.id;

    // Organizer B cannot add tier, edit, publish, or unpublish Organizer A's event
    const bTier = await requestJson(baseUrl, `/api/events/${eventId}/tiers`, {
      method: 'POST',
      token: orgB.token,
      body: { name: 'Hack', priceCents: 100, capacity: 1 },
    });
    assert.equal(bTier.status, 403);

    const bEdit = await requestJson(baseUrl, `/api/events/${eventId}`, {
      method: 'PATCH',
      token: orgB.token,
      body: { title: 'Hijacked' },
    });
    assert.equal(bEdit.status, 403);

    const tier = await requestJson(baseUrl, `/api/events/${eventId}/tiers`, {
      method: 'POST',
      token: orgA.token,
      body: { name: 'General', priceCents: 5000, capacity: 5 },
    });
    const bPub = await requestJson(baseUrl, `/api/events/${eventId}/publish`, {
      method: 'POST',
      token: orgB.token,
    });
    assert.equal(bPub.status, 403);

    await requestJson(baseUrl, `/api/events/${eventId}/publish`, {
      method: 'POST',
      token: orgA.token,
    });

    const bUnpub = await requestJson(baseUrl, `/api/events/${eventId}/unpublish`, {
      method: 'POST',
      token: orgB.token,
    });
    assert.equal(bUnpub.status, 403);

    // Attendee A books ticket; Attendee B cannot read it
    const booking = await requestJson(baseUrl, '/api/bookings', {
      method: 'POST',
      token: attA.token,
      body: { tierId: tier.data.tier.id, quantity: 1 },
    });
    assert.equal(booking.status, 201);
    const ref = booking.data.booking.reference;

    const bRead = await requestJson(baseUrl, `/api/bookings/${ref}`, { token: attB.token });
    assert.equal(bRead.status, 403);
    assert.equal(bRead.data.error.code, 'FORBIDDEN');

    // GET /api/bookings returns only caller's own bookings
    const listA = await requestJson(baseUrl, '/api/bookings', { token: attA.token });
    const listB = await requestJson(baseUrl, '/api/bookings', { token: attB.token });
    assert.equal(listA.data.bookings.length, 1);
    assert.equal(listB.data.bookings.length, 0);

    // Confirm config tokenSecret is wired cleanly
    assert.ok(config.tokenSecret);
  });
});
