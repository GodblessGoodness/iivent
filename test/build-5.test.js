import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { config } from '../src/config.js';
import { openDatabase } from '../src/db/connection.js';
import { createAppServer } from '../src/http/app.js';
import { createMockPaymentGateway } from '../src/lib/mockPaymentGateway.js';
import { signToken } from '../src/lib/token.js';
import { createSqliteRepository } from '../src/repositories/sqlite.js';
import { createBookingService } from '../src/services/bookingService.js';
import { seedDatabase } from '../scripts/seed.js';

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

test('SQLite persists users, events, tiers, bookings, and waitlists across server restarts', async () => {
  const tempDir = await mkdtemp(join(tmpdir(), 'iivent-persist-'));
  const dbPath = join(tempDir, 'app.sqlite');

  try {
    let eventId;
    let tierId;
    let bookingRef;

    // Seed an explicit user directly in SQLite before Server #1 starts
    const initDb = openDatabase(dbPath);
    const initRepo = createSqliteRepository(initDb);
    await initRepo.createUser({
      id: 'org-persist',
      email: 'persist@iivent.local',
      name: 'Persist Organizer',
      role: 'organizer',
    });
    initDb.close();

    // Server #1: create event, add tier, publish, book all seats, pay, join waitlist
    await withServer({ dbPath }, async (baseUrl) => {
      const ev = await requestJson(baseUrl, '/api/events', {
        method: 'POST',
        userId: 'org-persist',
        body: {
          title: 'Persistent Conf',
          city: 'Lagos',
          venue: 'Landmark',
          startsAt: '2026-12-22T10:00:00Z',
        },
      });
      assert.equal(ev.status, 201);
      eventId = ev.data.event.id;

      const tier = await requestJson(baseUrl, `/api/events/${eventId}/tiers`, {
        method: 'POST',
        userId: 'org-persist',
        body: { name: 'Standard', priceCents: 250000, capacity: 2 },
      });
      assert.equal(tier.status, 201);
      tierId = tier.data.tier.id;

      const pub = await requestJson(baseUrl, `/api/events/${eventId}/publish`, {
        method: 'POST',
        userId: 'org-persist',
      });
      assert.equal(pub.status, 200);

      const book = await requestJson(baseUrl, '/api/bookings', {
        method: 'POST',
        userId: 'buyer-1',
        body: { tierId, quantity: 2 },
      });
      assert.equal(book.status, 201);
      bookingRef = book.data.booking.reference;

      const pay = await requestJson(baseUrl, `/api/bookings/${bookingRef}/pay`, {
        method: 'POST',
        userId: 'buyer-1',
        body: { outcome: 'success' },
      });
      assert.equal(pay.status, 200);

      const wait = await requestJson(baseUrl, '/api/waitlist', {
        method: 'POST',
        userId: 'waiter-1',
        body: { tierId, quantity: 1 },
      });
      assert.equal(wait.status, 201);
      assert.equal(wait.data.waitlist.position, 1);
    });

    // Server #2 (fresh server instance reading same SQLite file)
    await withServer({ dbPath }, async (baseUrl) => {
      const list = await requestJson(baseUrl, '/api/events?city=lagos');
      assert.equal(list.status, 200);
      assert.equal(list.data.events.length, 1);
      assert.equal(list.data.events[0].title, 'Persistent Conf');
      assert.equal(list.data.events[0].seatsLeft, 0);

      const booking = await requestJson(baseUrl, `/api/bookings/${bookingRef}`, {
        userId: 'buyer-1',
      });
      assert.equal(booking.status, 200);
      assert.equal(booking.data.booking.status, 'paid');
      assert.equal(booking.data.booking.quantity, 2);

      // Next waiter gets position 2 (waiter-1 survived restart)
      const wait2 = await requestJson(baseUrl, '/api/waitlist', {
        method: 'POST',
        userId: 'waiter-2',
        body: { tierId, quantity: 1 },
      });
      assert.equal(wait2.status, 201);
      assert.equal(wait2.data.waitlist.position, 2);
    });

    // Verify user record also survived restart
    const checkDb = openDatabase(dbPath);
    try {
      const checkRepo = createSqliteRepository(checkDb);
      const savedUser = await checkRepo.findUserById('org-persist');
      assert.equal(savedUser.email, 'persist@iivent.local');
      assert.equal(savedUser.role, 'organizer');
    } finally {
      checkDb.close();
    }
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
});

test('S08 prevents overselling: 50 concurrent HTTP requests for 1 seat yield 1 success and 49 SOLD_OUT', async () => {
  const tempDir = await mkdtemp(join(tmpdir(), 'iivent-oversell-'));
  const dbPath = join(tempDir, 'oversell.sqlite');

  try {
    let tierId;

    await withServer({ dbPath }, async (baseUrl) => {
      const ev = await requestJson(baseUrl, '/api/events', {
        method: 'POST',
        userId: 'org-1',
        body: {
          title: 'Final Seat Show',
          city: 'Abuja',
          venue: 'Eagle Square',
          startsAt: '2026-12-31T20:00:00Z',
        },
      });
      const tier = await requestJson(baseUrl, `/api/events/${ev.data.event.id}/tiers`, {
        method: 'POST',
        userId: 'org-1',
        body: { name: 'Last Ticket', priceCents: 100000, capacity: 1 },
      });
      tierId = tier.data.tier.id;

      await requestJson(baseUrl, `/api/events/${ev.data.event.id}/publish`, {
        method: 'POST',
        userId: 'org-1',
      });

      const responses = await Promise.all(
        Array.from({ length: 50 }, (_, index) =>
          requestJson(baseUrl, '/api/bookings', {
            method: 'POST',
            userId: `rush-user-${index + 1}`,
            body: { tierId, quantity: 1 },
          }),
        ),
      );

      const successes = responses.filter((r) => r.status === 201);
      const soldOuts = responses.filter(
        (r) => r.status === 409 && r.data.error?.code === 'SOLD_OUT',
      );

      assert.equal(successes.length, 1);
      assert.equal(soldOuts.length, 49);

      const eventAfter = await requestJson(baseUrl, `/api/events/${ev.data.event.id}`);
      assert.equal(eventAfter.data.event.seatsLeft, 0);
      assert.equal(eventAfter.data.event.tiers[0].sold, 1);
    });

    const verifyDb = openDatabase(dbPath);
    try {
      const verifyRepo = createSqliteRepository(verifyDb);
      const bookings = await verifyRepo.listBookings();
      const tier = await verifyRepo.findTierById(tierId);
      assert.equal(bookings.length, 1);
      assert.equal(tier.sold, 1);
      assert.equal(tier.capacity, 1);
    } finally {
      verifyDb.close();
    }
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
});

test('S08 non-atomic read-check-write fails under concurrency (proving atomic UPDATE is required)', async () => {
  const db = openDatabase(':memory:');
  try {
    const baseRepo = createSqliteRepository(db);
    const ev = await baseRepo.createEvent({
      id: 'evt-race',
      organizerId: 'org-race',
      title: 'Race Test',
      city: 'Lagos',
      venue: 'Hall',
      startsAt: '2026-12-31T20:00:00Z',
      status: 'published',
    });
    const tier = await baseRepo.createTier({
      id: 'tier-race',
      eventId: ev.id,
      name: 'Single Seat',
      priceCents: 5000,
      capacity: 1,
      sold: 0,
    });

    // Simulate removing the atomic SQL fix by doing async read-check-write
    const brokenRepo = {
      ...baseRepo,
      async reserveSeats(targetTierId, quantity) {
        const current = await baseRepo.findTierById(targetTierId);
        await new Promise((resolve) => setTimeout(resolve, 10)); // async yield exposes race
        if (current.capacity - current.sold < quantity) {
          throw new Error('SOLD_OUT');
        }
        current.sold += quantity;
        return baseRepo.updateTier(current);
      },
    };

    const brokenService = createBookingService(brokenRepo, createMockPaymentGateway());
    const results = await Promise.allSettled(
      Array.from({ length: 10 }, (_, i) =>
        brokenService.bookTickets(`user-${i}`, { tierId: tier.id, quantity: 1 }),
      ),
    );
    const succeeded = results.filter((r) => r.status === 'fulfilled').length;
    assert.ok(succeeded > 1, `Expected race condition oversell (>1), got ${succeeded}`);
  } finally {
    db.close();
  }
});

test('SQLite schema enforces CHECK, UNIQUE, FOREIGN KEY constraints and resists SQL injection', async () => {
  const db = openDatabase(':memory:');
  try {
    const repo = createSqliteRepository(db);
    const ev = await repo.createEvent({
      id: 'evt-1',
      organizerId: 'org-1',
      title: 'Safe Event',
      city: 'Lagos',
      venue: 'Hub',
      startsAt: '2026-12-20T18:00:00Z',
      status: 'published',
    });
    await repo.createTier({
      id: 'tier-1',
      eventId: ev.id,
      name: 'General',
      priceCents: 1000,
      capacity: 2,
      sold: 0,
    });

    // CHECK (sold >= 0 AND sold <= capacity)
    assert.throws(() => {
      db.prepare('UPDATE ticket_tiers SET sold = 3 WHERE id = ?').run('tier-1');
    });
    assert.throws(() => {
      db.prepare('UPDATE ticket_tiers SET sold = -1 WHERE id = ?').run('tier-1');
    });

    // FOREIGN KEY constraint
    assert.throws(() => {
      db.prepare(
        'INSERT INTO ticket_tiers (id, event_id, name, price_cents, capacity, sold, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      ).run('tier-bad', 'missing-event', 'VIP', 1000, 10, 0, new Date().toISOString());
    });

    // UNIQUE constraint on users.email
    await repo.createUser({
      id: 'u1',
      email: 'dup@iivent.local',
      name: 'One',
      role: 'attendee',
    });
    await assert.rejects(
      () =>
        repo.createUser({
          id: 'u2',
          email: 'dup@iivent.local',
          name: 'Two',
          role: 'attendee',
        }),
      (err) => err.code === 'EMAIL_TAKEN',
    );

    // Parameterized queries treat SQL injection input as literal text
    const injected = await repo.createEvent({
      id: 'evt-inj',
      organizerId: 'org-1',
      title: "Hack'; DROP TABLE events; --",
      city: 'Lagos',
      venue: 'Hub',
      startsAt: '2026-12-21T18:00:00Z',
      status: 'published',
    });
    assert.equal(injected.title, "Hack'; DROP TABLE events; --");
    assert.equal((await repo.listEvents()).length, 2);
  } finally {
    db.close();
  }
});

test('seedDatabase populates sample data once and is idempotent on repeat runs', async () => {
  const tempDir = await mkdtemp(join(tmpdir(), 'iivent-seed-'));
  const dbPath = join(tempDir, 'seed.sqlite');
  try {
    const first = await seedDatabase(dbPath);
    assert.equal(first.seeded, true);
    assert.equal(first.events, 2);

    const second = await seedDatabase(dbPath);
    assert.equal(second.seeded, false);
    assert.equal(second.events, 2);
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
});
