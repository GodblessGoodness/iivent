import test from 'node:test';
import assert from 'node:assert/strict';
import { config } from '../src/config.js';
import { createAppServer } from '../src/http/app.js';
import { createMockPaymentGateway } from '../src/lib/mockPaymentGateway.js';
import { signToken } from '../src/lib/token.js';

function authHeaderFor(userId) {
  const role = userId.startsWith('org') ? 'organizer' : 'attendee';
  const token = signToken(
    { sub: userId, email: `${userId}@test.local`, name: userId, role },
    { secret: config.tokenSecret },
  );
  return `Bearer ${token}`;
}

async function withApiServer(options, fn) {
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

async function requestJson(baseUrl, path, { method = 'GET', userId, body } = {}) {
  const headers = {};
  if (userId !== undefined) headers.authorization = authHeaderFor(userId);
  if (body !== undefined) headers['content-type'] = 'application/json';

  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = await response.json();
  return { status: response.status, data };
}

function assertErrorEnvelope(data, expectedCode) {
  assert.deepEqual(Object.keys(data), ['error']);
  assert.deepEqual(Object.keys(data.error).sort(), ['code', 'message']);
  assert.equal(data.error.code, expectedCode);
  assert.equal(typeof data.error.message, 'string');
  assert.ok(data.error.message.length > 0);
}

async function seedPublishedEvent(baseUrl, {
  userId = 'org-1',
  title = 'Lagos Tech Meetup',
  city = 'Lagos',
  venue = 'Yaba Hub',
  startsAt = '2026-12-05T17:00:00Z',
  tierName = 'General',
  priceCents = 500000,
  capacity = 3,
} = {}) {
  const ev = await requestJson(baseUrl, '/api/events', {
    method: 'POST',
    userId,
    body: { title, city, venue, startsAt },
  });
  assert.equal(ev.status, 201);

  const tier = await requestJson(baseUrl, `/api/events/${ev.data.event.id}/tiers`, {
    method: 'POST',
    userId,
    body: { name: tierName, priceCents, capacity },
  });
  assert.equal(tier.status, 201);

  const pub = await requestJson(baseUrl, `/api/events/${ev.data.event.id}/publish`, {
    method: 'POST',
    userId,
  });
  assert.equal(pub.status, 200);

  return { event: pub.data.event, tier: tier.data.tier };
}

// ─────────────────────────────────────────────────────────────
// S02, S03, S04 — Events, Tiers, Publishing via API
// ─────────────────────────────────────────────────────────────

test('S02 creates a draft event via API, hides it publicly, and validates inputs', async () => {
  await withApiServer(async (baseUrl) => {
    const missingAuth = await requestJson(baseUrl, '/api/events', {
      method: 'POST',
      body: { title: 'Event', city: 'Lagos', startsAt: '2026-12-05T17:00:00Z' },
    });
    assert.equal(missingAuth.status, 401);
    assertErrorEnvelope(missingAuth.data, 'UNAUTHENTICATED');

    const created = await requestJson(baseUrl, '/api/events', {
      method: 'POST',
      userId: 'org-1',
      body: { title: 'Lagos Tech Meetup', city: 'Lagos', venue: 'Yaba Hub', startsAt: '2026-12-05T17:00:00Z' },
    });
    assert.equal(created.status, 201);
    assert.equal(created.data.event.status, 'draft');
    assert.ok(created.data.event.id);

    const publicList = await requestJson(baseUrl, '/api/events');
    assert.equal(publicList.status, 200);
    assert.deepEqual(publicList.data.events, []);

    for (const badBody of [
      { title: '', city: 'Lagos', startsAt: '2026-12-05' },
      { title: 'Event', city: '', startsAt: '2026-12-05' },
      { title: 'Event', city: 'Lagos', startsAt: 'not-a-date' },
    ]) {
      const bad = await requestJson(baseUrl, '/api/events', {
        method: 'POST',
        userId: 'org-1',
        body: badBody,
      });
      assert.equal(bad.status, 400);
      assertErrorEnvelope(bad.data, 'VALIDATION');
    }
  });
});

test('S03 adds ticket tiers via API and rejects invalid price/capacity or unknown event', async () => {
  await withApiServer(async (baseUrl) => {
    const ev = await requestJson(baseUrl, '/api/events', {
      method: 'POST',
      userId: 'org-1',
      body: { title: 'Draft Show', city: 'Abuja', venue: 'Transcorp', startsAt: '2026-12-10T18:00:00Z' },
    });

    const tierRes = await requestJson(baseUrl, `/api/events/${ev.data.event.id}/tiers`, {
      method: 'POST',
      userId: 'org-1',
      body: { name: 'General', priceCents: 500000, capacity: 100 },
    });
    assert.equal(tierRes.status, 201);
    assert.equal(tierRes.data.tier.sold, 0);
    assert.equal(tierRes.data.tier.seatsLeft, 100);

    for (const badTier of [
      { name: 'Bad Price', priceCents: 12.5, capacity: 10 },
      { name: 'Neg Price', priceCents: -1, capacity: 10 },
      { name: 'Zero Cap', priceCents: 100, capacity: 0 },
    ]) {
      const bad = await requestJson(baseUrl, `/api/events/${ev.data.event.id}/tiers`, {
        method: 'POST',
        userId: 'org-1',
        body: badTier,
      });
      assert.equal(bad.status, 400);
      assertErrorEnvelope(bad.data, 'VALIDATION');
    }

    const notFound = await requestJson(baseUrl, '/api/events/no-such-id/tiers', {
      method: 'POST',
      userId: 'org-1',
      body: { name: 'VIP', priceCents: 1000, capacity: 10 },
    });
    assert.equal(notFound.status, 404);
    assertErrorEnvelope(notFound.data, 'NOT_FOUND');
  });
});

test('S04 enforces publish requires tiers and toggles public visibility via API', async () => {
  await withApiServer(async (baseUrl) => {
    const ev = await requestJson(baseUrl, '/api/events', {
      method: 'POST',
      userId: 'org-1',
      body: { title: 'Empty Event', city: 'Lagos', startsAt: '2026-12-12T18:00:00Z' },
    });
    const eventId = ev.data.event.id;

    const failPub = await requestJson(baseUrl, `/api/events/${eventId}/publish`, {
      method: 'POST',
      userId: 'org-1',
    });
    assert.equal(failPub.status, 409);
    assertErrorEnvelope(failPub.data, 'INVALID_STATE');

    await requestJson(baseUrl, `/api/events/${eventId}/tiers`, {
      method: 'POST',
      userId: 'org-1',
      body: { name: 'Standard', priceCents: 2000, capacity: 20 },
    });

    const pub = await requestJson(baseUrl, `/api/events/${eventId}/publish`, {
      method: 'POST',
      userId: 'org-1',
    });
    assert.equal(pub.status, 200);
    assert.equal(pub.data.event.status, 'published');

    const listed1 = await requestJson(baseUrl, '/api/events');
    assert.equal(listed1.data.events.length, 1);

    const unpub = await requestJson(baseUrl, `/api/events/${eventId}/unpublish`, {
      method: 'POST',
      userId: 'org-1',
    });
    assert.equal(unpub.status, 200);
    assert.equal(unpub.data.event.status, 'draft');

    const listed2 = await requestJson(baseUrl, '/api/events');
    assert.equal(listed2.data.events.length, 0);
  });
});

// ─────────────────────────────────────────────────────────────
// S05 — Search, Filter, and Sort via GET /api/events
// ─────────────────────────────────────────────────────────────

test('S05 searches, filters, sorts published events and validates query params', async () => {
  await withApiServer(async (baseUrl) => {
    await seedPublishedEvent(baseUrl, {
      title: 'Lagos Tech Meetup',
      city: 'Lagos',
      startsAt: '2026-12-05T17:00:00Z',
      priceCents: 500000,
      capacity: 10,
    });
    await seedPublishedEvent(baseUrl, {
      title: 'Abuja Jazz Night',
      city: 'Abuja',
      startsAt: '2026-12-06T19:00:00Z',
      priceCents: 250000,
      capacity: 5,
    });

    const byQuery = await requestJson(baseUrl, '/api/events?q=JAZZ');
    assert.equal(byQuery.status, 200);
    assert.deepEqual(byQuery.data.events.map((e) => e.title), ['Abuja Jazz Night']);

    const byCity = await requestJson(baseUrl, '/api/events?city=lagos');
    assert.equal(byCity.status, 200);
    assert.deepEqual(byCity.data.events.map((e) => e.title), ['Lagos Tech Meetup']);

    const byPrice = await requestJson(baseUrl, '/api/events?maxPriceCents=300000&sortBy=price');
    assert.equal(byPrice.status, 200);
    assert.deepEqual(byPrice.data.events.map((e) => e.title), ['Abuja Jazz Night']);

    const byToDate = await requestJson(baseUrl, '/api/events?to=2026-12-05');
    assert.equal(byToDate.status, 200);
    assert.deepEqual(byToDate.data.events.map((e) => e.title), ['Lagos Tech Meetup']);

    const bySortPrice = await requestJson(baseUrl, '/api/events?sortBy=price');
    assert.deepEqual(bySortPrice.data.events.map((e) => e.title), [
      'Abuja Jazz Night',
      'Lagos Tech Meetup',
    ]);

    for (const badQuery of [
      '/api/events?from=not-a-date',
      '/api/events?maxPriceCents=12.5',
      '/api/events?sortBy=popularity',
    ]) {
      const bad = await requestJson(baseUrl, badQuery);
      assert.equal(bad.status, 400);
      assertErrorEnvelope(bad.data, 'VALIDATION');
    }
  });
});

// ─────────────────────────────────────────────────────────────
// S06, S07, Cancel & Waitlist — Bookings, Mock Payment, Cancel
// ─────────────────────────────────────────────────────────────

test('S06 books seats in whole cents, rejects overselling, and validates quantities', async () => {
  await withApiServer(async (baseUrl) => {
    const { event, tier } = await seedPublishedEvent(baseUrl, { priceCents: 150000, capacity: 3 });

    const booked = await requestJson(baseUrl, '/api/bookings', {
      method: 'POST',
      userId: 'user-1',
      body: { tierId: tier.id, quantity: 2 },
    });
    assert.equal(booked.status, 201);
    assert.equal(booked.data.booking.status, 'pending');
    assert.equal(booked.data.booking.amountCents, 300000);
    assert.equal(booked.data.booking.reference.length, 8);

    const afterEvent = await requestJson(baseUrl, `/api/events/${event.id}`);
    assert.equal(afterEvent.data.event.seatsLeft, 1);

    const oversell = await requestJson(baseUrl, '/api/bookings', {
      method: 'POST',
      userId: 'user-2',
      body: { tierId: tier.id, quantity: 2 },
    });
    assert.equal(oversell.status, 409);
    assertErrorEnvelope(oversell.data, 'SOLD_OUT');

    // Seats unchanged after rejected oversell
    const afterOversell = await requestJson(baseUrl, `/api/events/${event.id}`);
    assert.equal(afterOversell.data.event.seatsLeft, 1);

    for (const badQty of [0, -1, 1.5, 11]) {
      const bad = await requestJson(baseUrl, '/api/bookings', {
        method: 'POST',
        userId: 'user-2',
        body: { tierId: tier.id, quantity: badQty },
      });
      assert.equal(bad.status, 400);
      assertErrorEnvelope(bad.data, 'VALIDATION');
    }
  });
});

test('S07 pays pending booking, handles declines without losing pending, rejects double pay & wrong user', async () => {
  let chargeCalls = 0;
  const baseGateway = createMockPaymentGateway();
  const spyGateway = {
    async charge(args) {
      chargeCalls += 1;
      return baseGateway.charge(args);
    },
  };

  await withApiServer({ paymentGateway: spyGateway }, async (baseUrl) => {
    const { tier } = await seedPublishedEvent(baseUrl, { priceCents: 250000, capacity: 5 });

    const booked = await requestJson(baseUrl, '/api/bookings', {
      method: 'POST',
      userId: 'user-1',
      body: { tierId: tier.id, quantity: 1 },
    });
    const ref = booked.data.booking.reference;

    // Another user cannot pay for user-1's booking
    const forbidden = await requestJson(baseUrl, `/api/bookings/${ref}/pay`, {
      method: 'POST',
      userId: 'user-2',
      body: { outcome: 'success' },
    });
    assert.equal(forbidden.status, 403);
    assertErrorEnvelope(forbidden.data, 'FORBIDDEN');
    assert.equal(chargeCalls, 0);

    // Declined card leaves booking pending so user can retry
    const declined = await requestJson(baseUrl, `/api/bookings/${ref}/pay`, {
      method: 'POST',
      userId: 'user-1',
      body: { outcome: 'decline' },
    });
    assert.equal(declined.status, 402);
    assertErrorEnvelope(declined.data, 'PAYMENT_DECLINED');
    assert.equal(chargeCalls, 1);

    // Retry succeeds
    const paid = await requestJson(baseUrl, `/api/bookings/${ref}/pay`, {
      method: 'POST',
      userId: 'user-1',
      body: { outcome: 'success' },
    });
    assert.equal(paid.status, 200);
    assert.equal(paid.data.booking.status, 'paid');
    assert.equal(paid.data.booking.reference, ref);
    assert.equal(chargeCalls, 2);

    // Paying again is rejected and never charges the card a second time
    const secondPay = await requestJson(baseUrl, `/api/bookings/${ref}/pay`, {
      method: 'POST',
      userId: 'user-1',
      body: { outcome: 'success' },
    });
    assert.equal(secondPay.status, 409);
    assertErrorEnvelope(secondPay.data, 'INVALID_TRANSITION');
    assert.equal(chargeCalls, 2);
  });
});

test('Cancel releases unpaid seats, rejects paying cancelled or double cancel, and waitlist accepts sold-out tiers', async () => {
  await withApiServer(async (baseUrl) => {
    const { event, tier } = await seedPublishedEvent(baseUrl, { priceCents: 100000, capacity: 2 });

    // Waitlist fails when seats are available
    const notSoldOut = await requestJson(baseUrl, '/api/waitlist', {
      method: 'POST',
      userId: 'user-wait',
      body: { tierId: tier.id, quantity: 1 },
    });
    assert.equal(notSoldOut.status, 409);
    assertErrorEnvelope(notSoldOut.data, 'NOT_SOLD_OUT');

    // Book all 2 seats
    const booked = await requestJson(baseUrl, '/api/bookings', {
      method: 'POST',
      userId: 'user-1',
      body: { tierId: tier.id, quantity: 2 },
    });
    const ref = booked.data.booking.reference;

    // Now waitlist succeeds in FIFO order
    const wait1 = await requestJson(baseUrl, '/api/waitlist', {
      method: 'POST',
      userId: 'user-wait-1',
      body: { tierId: tier.id, quantity: 1 },
    });
    assert.equal(wait1.status, 201);
    assert.equal(wait1.data.waitlist.position, 1);

    const wait2 = await requestJson(baseUrl, '/api/waitlist', {
      method: 'POST',
      userId: 'user-wait-2',
      body: { tierId: tier.id, quantity: 1 },
    });
    assert.equal(wait2.status, 201);
    assert.equal(wait2.data.waitlist.position, 2);

    // Cancel pending booking -> releases 2 seats and auto-promotes user-wait-1 (1 seat)
    const cancelled = await requestJson(baseUrl, `/api/bookings/${ref}/cancel`, {
      method: 'POST',
      userId: 'user-1',
    });
    assert.equal(cancelled.status, 200);
    assert.equal(cancelled.data.booking.status, 'cancelled');

    const evAfterCancel = await requestJson(baseUrl, `/api/events/${event.id}`);
    assert.equal(evAfterCancel.data.event.seatsLeft, 1);

    // Paying cancelled booking is rejected with INVALID_TRANSITION
    const payCancelled = await requestJson(baseUrl, `/api/bookings/${ref}/pay`, {
      method: 'POST',
      userId: 'user-1',
      body: { outcome: 'success' },
    });
    assert.equal(payCancelled.status, 409);
    assertErrorEnvelope(payCancelled.data, 'INVALID_TRANSITION');

    // Cancelling twice is rejected with INVALID_TRANSITION
    const cancelAgain = await requestJson(baseUrl, `/api/bookings/${ref}/cancel`, {
      method: 'POST',
      userId: 'user-1',
    });
    assert.equal(cancelAgain.status, 409);
    assertErrorEnvelope(cancelAgain.data, 'INVALID_TRANSITION');
  });
});

