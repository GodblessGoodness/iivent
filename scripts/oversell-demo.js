import { createAppServer } from '../src/http/app.js';
import { openDatabase } from '../src/db/connection.js';
import { createSqliteRepository } from '../src/repositories/sqlite.js';

async function runOversellDemo() {
  const db = openDatabase(':memory:');
  const repository = createSqliteRepository(db);
  const server = createAppServer({ repository });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const created = await fetch(`${baseUrl}/api/events`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-user-id': 'org-1' },
      body: JSON.stringify({
        title: 'Last Ticket Concert',
        city: 'Lagos',
        venue: 'Eko Convention Centre',
        startsAt: '2026-12-30T20:00:00Z',
      }),
    }).then((r) => r.json());

    const tierRes = await fetch(`${baseUrl}/api/events/${created.event.id}/tiers`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-user-id': 'org-1' },
      body: JSON.stringify({ name: 'Last Seat', priceCents: 100000, capacity: 1 }),
    }).then((r) => r.json());

    await fetch(`${baseUrl}/api/events/${created.event.id}/publish`, {
      method: 'POST',
      headers: { 'x-user-id': 'org-1' },
    });

    const tierId = tierRes.tier.id;
    const requests = Array.from({ length: 50 }, (_, index) =>
      fetch(`${baseUrl}/api/bookings`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-user-id': `attendee-${index + 1}`,
        },
        body: JSON.stringify({ tierId, quantity: 1 }),
      }).then(async (res) => ({ status: res.status, body: await res.json() })),
    );

    const results = await Promise.all(requests);
    const succeeded = results.filter((r) => r.status === 201).length;
    const soldOut = results.filter((r) => r.status === 409 && r.body.error?.code === 'SOLD_OUT').length;
    const tierAfter = await repository.findTierById(tierId);

    console.log('50 concurrent booking requests for 1 remaining seat:');
    console.log(`- Bookings succeeded: ${succeeded}`);
    console.log(`- Rejected (SOLD_OUT): ${soldOut}`);
    console.log(`- Seats sold in DB:   ${tierAfter.sold} / ${tierAfter.capacity}`);

    if (succeeded !== 1 || soldOut !== 49 || tierAfter.sold !== 1) {
      process.exitCode = 1;
    }
  } finally {
    await new Promise((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
    db.close();
  }
}

runOversellDemo();
