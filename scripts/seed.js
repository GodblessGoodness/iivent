import { config } from '../src/config.js';
import { openDatabase } from '../src/db/connection.js';
import { createSqliteRepository } from '../src/repositories/sqlite.js';
import { createEventService } from '../src/services/eventService.js';

export async function seedDatabase(dbPath = config.dbPath) {
  const db = openDatabase(dbPath);
  try {
    const repository = createSqliteRepository(db);
    const eventService = createEventService(repository);

    const existingEvents = await repository.listEvents();
    if (existingEvents.length > 0) {
      console.log(`[seed] Database already contains ${existingEvents.length} event(s); skipping.`);
      return { seeded: false, events: existingEvents.length };
    }

    const organizer = await repository.createUser({
      id: 'org-1',
      email: 'organizer@iivent.local',
      name: 'Ada Organizer',
      role: 'organizer',
    });

    await repository.createUser({
      id: 'user-1',
      email: 'bayo@iivent.local',
      name: 'Bayo Attendee',
      role: 'attendee',
    });

    const techEvent = await eventService.createEvent(organizer.id, {
      title: 'Lagos Tech Meetup',
      city: 'Lagos',
      venue: 'Yaba Hub',
      startsAt: '2026-12-20T18:00:00Z',
    });
    await eventService.addTier(organizer.id, techEvent.id, {
      name: 'General',
      priceCents: 500000,
      capacity: 100,
    });
    await eventService.addTier(organizer.id, techEvent.id, {
      name: 'VIP',
      priceCents: 1500000,
      capacity: 20,
    });
    await eventService.publishEvent(organizer.id, techEvent.id);

    const jazzEvent = await eventService.createEvent(organizer.id, {
      title: 'Abuja Jazz Night',
      city: 'Abuja',
      venue: 'Transcorp Hilton',
      startsAt: '2026-12-28T20:00:00Z',
    });
    await eventService.addTier(organizer.id, jazzEvent.id, {
      name: 'Standard',
      priceCents: 750000,
      capacity: 60,
    });
    await eventService.publishEvent(organizer.id, jazzEvent.id);

    console.log(`[seed] Seeded 2 published events into ${dbPath}`);
    return { seeded: true, events: 2 };
  } finally {
    db.close();
  }
}

if (import.meta.url === `file://${process.argv[1].replace(/\\/g, '/')}`) {
  seedDatabase().catch((error) => {
    console.error('[seed] Failed:', error);
    process.exit(1);
  });
}
