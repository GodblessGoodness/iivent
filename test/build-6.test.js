import test from 'node:test';
import assert from 'node:assert/strict';
import { config } from '../src/config.js';
import { openDatabase } from '../src/db/connection.js';
import { createAppServer } from '../src/http/app.js';
import { createMockPaymentGateway } from '../src/lib/mockPaymentGateway.js';
import { signToken } from '../src/lib/token.js';
import { createSqliteRepository } from '../src/repositories/sqlite.js';
import { createBookingService } from '../src/services/bookingService.js';
import { createEventService } from '../src/services/eventService.js';
import { createExpirationWorker } from '../src/services/expirationWorker.js';
import { WAITLIST_STATUSES } from '../src/domain/waitlist.js';

function authHeaderFor(userId) {
  const role = userId.startsWith('org') ? 'organizer' : 'attendee';
  const token = signToken(
    { sub: userId, email: `${userId}@test.local`, name: userId, role },
    { secret: config.tokenSecret },
  );
  return `Bearer ${token}`;
}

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

async function requestJson(baseUrl, path, { method = 'GET', userId, body } = {}) {
  const headers = {};
  if (userId !== undefined) headers.authorization = authHeaderFor(userId);
  if (body !== undefined) headers['content-type'] = 'application/json';

  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  return { status: response.status, data: await response.json() };
}

function makeClock(startIso = '2026-12-20T12:00:00.000Z') {
  let currentMs = new Date(startIso).getTime();
  return {
    now: () => new Date(currentMs),
    advanceMinutes: (minutes) => {
      currentMs += minutes * 60 * 1000;
    },
  };
}

async function setupSoldOutEvent(repository, eventService, bookingService, capacity = 1) {
  const event = await eventService.createEvent('org-1', {
    title: 'Waitlist Concert',
    city: 'Lagos',
    venue: 'Eko Hotel',
    startsAt: '2026-12-30T19:00:00Z',
  });
  const tier = await eventService.addTier('org-1', event.id, {
    name: 'VIP',
    priceCents: 200000,
    capacity,
  });
  await eventService.publishEvent('org-1', event.id);
  const booking = await bookingService.bookTickets('buyer-1', {
    tierId: tier.id,
    quantity: capacity,
  });
  return { event, tier, booking };
}

test('POST /api/events/:eventId/waitlist enforces sold-out, FIFO order, duplicates, and event ownership', async () => {
  const db = openDatabase(':memory:');
  try {
    const repository = createSqliteRepository(db);
    const eventService = createEventService(repository);
    const bookingService = createBookingService(repository, createMockPaymentGateway());

    await withServer({ repository, eventService, bookingService }, async (baseUrl) => {
      const event = await eventService.createEvent('org-1', {
        title: 'Tech Summit',
        city: 'Lagos',
        venue: 'Landmark',
        startsAt: '2026-12-28T10:00:00Z',
      });
      const tier = await eventService.addTier('org-1', event.id, {
        name: 'Front Row',
        priceCents: 100000,
        capacity: 1,
      });
      await eventService.publishEvent('org-1', event.id);

      // Not sold out yet -> rejected
      const openErr = await requestJson(baseUrl, `/api/events/${event.id}/waitlist`, {
        method: 'POST',
        userId: 'wait-1',
        body: { tierId: tier.id, quantity: 1 },
      });
      assert.equal(openErr.status, 409);
      assert.equal(openErr.data.error.code, 'NOT_SOLD_OUT');

      // Sell out the tier
      const booked = await requestJson(baseUrl, '/api/bookings', {
        method: 'POST',
        userId: 'buyer-1',
        body: { tierId: tier.id, quantity: 1 },
      });
      assert.equal(booked.status, 201);

      // Wrong event id -> 404
      const mismatch = await requestJson(baseUrl, '/api/events/wrong-event-id/waitlist', {
        method: 'POST',
        userId: 'wait-1',
        body: { tierId: tier.id, quantity: 1 },
      });
      assert.equal(mismatch.status, 404);
      assert.equal(mismatch.data.error.code, 'NOT_FOUND');

      // Waiter 1 and Waiter 2 join in FIFO order
      const w1 = await requestJson(baseUrl, `/api/events/${event.id}/waitlist`, {
        method: 'POST',
        userId: 'wait-1',
        body: { tierId: tier.id, quantity: 1 },
      });
      assert.equal(w1.status, 201);
      assert.equal(w1.data.waitlist.position, 1);

      const dup = await requestJson(baseUrl, `/api/events/${event.id}/waitlist`, {
        method: 'POST',
        userId: 'wait-1',
        body: { tierId: tier.id, quantity: 1 },
      });
      assert.equal(dup.status, 409);
      assert.equal(dup.data.error.code, 'ALREADY_ON_WAITLIST');

      const w2 = await requestJson(baseUrl, `/api/events/${event.id}/waitlist`, {
        method: 'POST',
        userId: 'wait-2',
        body: { tierId: tier.id, quantity: 1 },
      });
      assert.equal(w2.status, 201);
      assert.equal(w2.data.waitlist.position, 2);

      // GET waitlist by event and by tier query param
      const byEvent = await requestJson(baseUrl, `/api/events/${event.id}/waitlist`);
      assert.equal(byEvent.status, 200);
      assert.deepEqual(
        byEvent.data.waitlist.map((entry) => entry.userId),
        ['wait-1', 'wait-2'],
      );

      const byTier = await requestJson(baseUrl, `/api/waitlist?tierId=${tier.id}`);
      assert.equal(byTier.status, 200);
      assert.equal(byTier.data.waitlist.length, 2);
    });
  } finally {
    db.close();
  }
});

test('Expired pending bookings release seats, paid bookings survive, and paying expired returns 410', async () => {
  const clock = makeClock();
  const db = openDatabase(':memory:');
  try {
    const repository = createSqliteRepository(db);
    const eventService = createEventService(repository);
    const bookingService = createBookingService(repository, createMockPaymentGateway(), {
      now: clock.now,
      holdDurationMs: 10 * 60 * 1000,
    });

    const event = await eventService.createEvent('org-1', {
      title: 'Expiry Show',
      city: 'Abuja',
      venue: 'ICC',
      startsAt: '2026-12-30T19:00:00Z',
    });
    const tier = await eventService.addTier('org-1', event.id, {
      name: 'Regular',
      priceCents: 50000,
      capacity: 2,
    });
    await eventService.publishEvent('org-1', event.id);

    const unpaid = await bookingService.bookTickets('buyer-unpaid', { tierId: tier.id, quantity: 1 });
    const paid = await bookingService.bookTickets('buyer-paid', { tierId: tier.id, quantity: 1 });
    await bookingService.payBooking('buyer-paid', paid.reference, { outcome: 'success' });

    // Before 10 minutes: nothing expires
    clock.advanceMinutes(9);
    const earlyRun = await bookingService.expirePendingBookings();
    assert.equal(earlyRun.expiredCount, 0);

    // At 10 minutes: unpaid expires, paid stays paid, seat is released
    clock.advanceMinutes(2);
    await withServer({ repository, eventService, bookingService }, async (baseUrl) => {
      const payExpired = await requestJson(baseUrl, `/api/bookings/${unpaid.reference}/pay`, {
        method: 'POST',
        userId: 'buyer-unpaid',
        body: { outcome: 'success' },
      });
      assert.equal(payExpired.status, 410);
      assert.equal(payExpired.data.error.code, 'BOOKING_EXPIRED');
    });

    const unpaidAfter = await repository.findBookingById(unpaid.id);
    const paidAfter = await repository.findBookingById(paid.id);
    const tierAfter = await repository.findTierById(tier.id);
    assert.equal(unpaidAfter.status, 'cancelled');
    assert.equal(paidAfter.status, 'paid');
    assert.equal(tierAfter.sold, 1);
  } finally {
    db.close();
  }
});

test('Expiration worker promotes FIFO waitlist offers in chain and marks claimed on payment', async () => {
  const clock = makeClock();
  const db = openDatabase(':memory:');
  try {
    const repository = createSqliteRepository(db);
    const eventService = createEventService(repository);
    const bookingService = createBookingService(repository, createMockPaymentGateway(), {
      now: clock.now,
      holdDurationMs: 10 * 60 * 1000,
      offerDurationMs: 10 * 60 * 1000,
    });
    const worker = createExpirationWorker({ bookingService, intervalMs: 60_000 });

    const { tier, booking: firstBooking } = await setupSoldOutEvent(
      repository,
      eventService,
      bookingService,
      1,
    );

    await bookingService.joinWaitlist('waiter-1', { tierId: tier.id, quantity: 1 });
    await bookingService.joinWaitlist('waiter-2', { tierId: tier.id, quantity: 1 });

    // Original booking expires -> waiter-1 is promoted automatically
    clock.advanceMinutes(11);
    const run1 = await worker.runOnce();
    assert.equal(run1.expiredCount, 1);
    assert.equal(run1.promoted.length, 1);
    assert.equal(run1.promoted[0].waitlistEntry.userId, 'waiter-1');
    assert.equal(run1.promoted[0].waitlistEntry.status, WAITLIST_STATUSES.OFFERED);
    assert.equal(run1.promoted[0].booking.userId, 'waiter-1');
    assert.equal(run1.promoted[0].booking.status, 'pending');

    // Seat remains reserved for waiter-1 (sold === 1)
    assert.equal((await repository.findBookingById(firstBooking.id)).status, 'cancelled');
    assert.equal((await repository.findTierById(tier.id)).sold, 1);

    // Waiter-1 does not pay within offer window -> waiter-1 expires, waiter-2 is promoted
    clock.advanceMinutes(11);
    const run2 = await worker.runOnce();
    assert.equal(run2.expiredCount, 1);
    assert.equal(run2.promoted.length, 1);
    assert.equal(run2.promoted[0].waitlistEntry.userId, 'waiter-2');
    assert.equal(run2.promoted[0].waitlistEntry.status, WAITLIST_STATUSES.OFFERED);

    const w2Booking = run2.promoted[0].booking;
    await bookingService.payBooking('waiter-2', w2Booking.reference, { outcome: 'success' });

    const entries = await repository.listWaitlist(tier.id);
    assert.equal(entries[0].userId, 'waiter-1');
    assert.equal(entries[0].status, WAITLIST_STATUSES.EXPIRED);
    assert.equal(entries[1].userId, 'waiter-2');
    assert.equal(entries[1].status, WAITLIST_STATUSES.CLAIMED);
    assert.equal((await repository.findTierById(tier.id)).sold, 1);

    // Confirm worker start/stop lifecycle
    worker.start();
    assert.equal(worker.isRunning(), true);
    worker.stop();
    assert.equal(worker.isRunning(), false);
  } finally {
    db.close();
  }
});

test('Cancelling a pending booking atomically promotes the next waiter', async () => {
  const db = openDatabase(':memory:');
  try {
    const repository = createSqliteRepository(db);
    const eventService = createEventService(repository);
    const bookingService = createBookingService(repository, createMockPaymentGateway());

    const { tier, booking } = await setupSoldOutEvent(repository, eventService, bookingService, 1);
    await bookingService.joinWaitlist('next-buyer', { tierId: tier.id, quantity: 1 });

    await bookingService.cancelBooking('buyer-1', booking.reference);

    const entries = await repository.listWaitlist(tier.id);
    assert.equal(entries[0].status, WAITLIST_STATUSES.OFFERED);
    assert.ok(entries[0].offeredBookingId);

    const promotedBooking = await repository.findBookingById(entries[0].offeredBookingId);
    assert.equal(promotedBooking.userId, 'next-buyer');
    assert.equal(promotedBooking.status, 'pending');
    assert.equal((await repository.findTierById(tier.id)).sold, 1);
  } finally {
    db.close();
  }
});

test('SQLite transaction rolls back completely when an error occurs mid-operation', async () => {
  const db = openDatabase(':memory:');
  try {
    const repository = createSqliteRepository(db);
    const eventService = createEventService(repository);
    const bookingService = createBookingService(repository, createMockPaymentGateway());
    const { tier } = await setupSoldOutEvent(repository, eventService, bookingService, 2);

    assert.throws(() => {
      db.exec('BEGIN IMMEDIATE;');
      try {
        db.prepare('UPDATE ticket_tiers SET sold = sold - 1 WHERE id = ?').run(tier.id);
        throw new Error('Simulated crash during waitlist promotion');
      } catch (err) {
        db.exec('ROLLBACK;');
        throw err;
      }
    }, /Simulated crash/);

    // Original sold count is preserved untouched
    const tierAfter = await repository.findTierById(tier.id);
    assert.equal(tierAfter.sold, 2);
  } finally {
    db.close();
  }
});
