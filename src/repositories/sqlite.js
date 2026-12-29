import { DomainError } from '../domain/errors.js';

export function createSqliteRepository(db) {
  if (!db) {
    throw new TypeError('createSqliteRepository requires a database connection');
  }

  const stmts = {
    ensureUser: db.prepare(
      'INSERT OR IGNORE INTO users (id, email, name, role, created_at) VALUES (?, ?, ?, ?, ?)',
    ),
    insertUser: db.prepare(
      'INSERT INTO users (id, email, name, role, password_hash, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    ),
    findUserById: db.prepare('SELECT id, email, name, role, password_hash, created_at FROM users WHERE id = ?'),
    findUserByEmail: db.prepare(
      'SELECT id, email, name, role, password_hash, created_at FROM users WHERE LOWER(email) = LOWER(?)',
    ),
    listUsers: db.prepare('SELECT id, email, name, role, password_hash, created_at FROM users ORDER BY rowid ASC'),

    insertEvent: db.prepare(
      'INSERT INTO events (id, organizer_id, title, city, venue, starts_at, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    ),
    findEventById: db.prepare(
      'SELECT id, organizer_id, title, city, venue, starts_at, status, created_at FROM events WHERE id = ?',
    ),
    updateEvent: db.prepare(
      'UPDATE events SET title = ?, city = ?, venue = ?, starts_at = ?, status = ? WHERE id = ?',
    ),
    listEvents: db.prepare(
      'SELECT id, organizer_id, title, city, venue, starts_at, status, created_at FROM events ORDER BY rowid ASC',
    ),
    listTierIdsByEventId: db.prepare('SELECT id FROM ticket_tiers WHERE event_id = ? ORDER BY rowid ASC'),

    insertTier: db.prepare(
      'INSERT INTO ticket_tiers (id, event_id, name, price_cents, capacity, sold, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    ),
    findTierById: db.prepare(
      'SELECT id, event_id, name, price_cents, capacity, sold, created_at FROM ticket_tiers WHERE id = ?',
    ),
    listTiersByEventId: db.prepare(
      'SELECT id, event_id, name, price_cents, capacity, sold, created_at FROM ticket_tiers WHERE event_id = ? ORDER BY rowid ASC',
    ),
    updateTier: db.prepare(
      'UPDATE ticket_tiers SET name = ?, price_cents = ?, capacity = ?, sold = ? WHERE id = ?',
    ),
    reserveSeats: db.prepare(
      'UPDATE ticket_tiers SET sold = sold + ? WHERE id = ? AND sold + ? <= capacity',
    ),
    releaseSeats: db.prepare(
      'UPDATE ticket_tiers SET sold = sold - ? WHERE id = ? AND sold >= ?',
    ),

    insertBooking: db.prepare(
      `INSERT INTO bookings (id, reference, user_id, event_id, tier_id, quantity, amount_cents, status, charge_id, created_at, paid_at, cancelled_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ),
    findBookingById: db.prepare(
      `SELECT id, reference, user_id, event_id, tier_id, quantity, amount_cents, status, charge_id, created_at, paid_at, cancelled_at
       FROM bookings WHERE id = ?`,
    ),
    findBookingByReference: db.prepare(
      `SELECT id, reference, user_id, event_id, tier_id, quantity, amount_cents, status, charge_id, created_at, paid_at, cancelled_at
       FROM bookings WHERE reference = ?`,
    ),
    updateBooking: db.prepare(
      'UPDATE bookings SET status = ?, charge_id = ?, paid_at = ?, cancelled_at = ? WHERE id = ?',
    ),
    listBookings: db.prepare(
      `SELECT id, reference, user_id, event_id, tier_id, quantity, amount_cents, status, charge_id, created_at, paid_at, cancelled_at
       FROM bookings ORDER BY rowid ASC`,
    ),

    insertWaitlist: db.prepare(
      'INSERT INTO waitlist (tier_id, user_id, quantity, joined_at) VALUES (?, ?, ?, ?)',
    ),
    countWaitlistByTier: db.prepare('SELECT COUNT(*) AS count FROM waitlist WHERE tier_id = ?'),
    peekWaitlist: db.prepare(
      'SELECT id, tier_id, user_id, quantity, joined_at FROM waitlist WHERE tier_id = ? ORDER BY id ASC LIMIT 1',
    ),
    deleteWaitlistById: db.prepare('DELETE FROM waitlist WHERE id = ?'),
    listWaitlist: db.prepare(
      'SELECT id, tier_id, user_id, quantity, joined_at FROM waitlist WHERE tier_id = ? ORDER BY id ASC',
    ),
  };

  function mapUser(row) {
    if (!row) return null;
    return {
      id: row.id,
      email: row.email,
      name: row.name,
      role: row.role,
      ...(row.password_hash ? { passwordHash: row.password_hash } : {}),
      createdAt: row.created_at,
    };
  }

  function mapEvent(row) {
    if (!row) return null;
    const tierRows = stmts.listTierIdsByEventId.all(row.id);
    return {
      id: row.id,
      organizerId: row.organizer_id,
      title: row.title,
      city: row.city,
      venue: row.venue,
      startsAt: row.starts_at,
      status: row.status,
      tierIds: tierRows.map((t) => t.id),
    };
  }

  function mapTier(row) {
    if (!row) return null;
    return {
      id: row.id,
      eventId: row.event_id,
      name: row.name,
      priceCents: row.price_cents,
      capacity: row.capacity,
      sold: row.sold,
    };
  }

  function mapBooking(row) {
    if (!row) return null;
    const booking = {
      id: row.id,
      reference: row.reference,
      userId: row.user_id,
      eventId: row.event_id,
      tierId: row.tier_id,
      quantity: row.quantity,
      amountCents: row.amount_cents,
      status: row.status,
      createdAt: row.created_at,
    };
    if (row.charge_id !== null) booking.chargeId = row.charge_id;
    if (row.paid_at !== null) booking.paidAt = row.paid_at;
    if (row.cancelled_at !== null) booking.cancelledAt = row.cancelled_at;
    return booking;
  }

  function mapWaitlist(row) {
    if (!row) return null;
    return {
      id: row.id,
      tierId: row.tier_id,
      userId: row.user_id,
      quantity: row.quantity,
      joinedAt: row.joined_at,
    };
  }

  function ensurePlaceholderUser(userId, role = 'attendee') {
    stmts.ensureUser.run(
      userId,
      `${userId}@placeholder.local`,
      userId,
      role,
      new Date().toISOString(),
    );
  }

  return {
    async createUser(user) {
      const createdAt = user.createdAt ?? new Date().toISOString();
      try {
        stmts.insertUser.run(
          user.id,
          user.email,
          user.name,
          user.role ?? 'attendee',
          user.passwordHash ?? null,
          createdAt,
        );
      } catch (error) {
        if (error.message?.includes('UNIQUE')) {
          throw new DomainError('EMAIL_TAKEN', 'An account with this email already exists');
        }
        throw error;
      }
      return mapUser(stmts.findUserById.get(user.id));
    },

    async findUserById(userId) {
      return mapUser(stmts.findUserById.get(userId));
    },

    async findUserByEmail(email) {
      return mapUser(stmts.findUserByEmail.get(email));
    },

    async listUsers() {
      return stmts.listUsers.all().map(mapUser);
    },

    async createEvent(event) {
      ensurePlaceholderUser(event.organizerId, 'organizer');
      stmts.insertEvent.run(
        event.id,
        event.organizerId,
        event.title,
        event.city,
        event.venue ?? '',
        event.startsAt,
        event.status ?? 'draft',
        event.createdAt ?? new Date().toISOString(),
      );
      return mapEvent(stmts.findEventById.get(event.id));
    },

    async findEventById(eventId) {
      return mapEvent(stmts.findEventById.get(eventId));
    },

    async updateEvent(event) {
      stmts.updateEvent.run(
        event.title,
        event.city,
        event.venue ?? '',
        event.startsAt,
        event.status,
        event.id,
      );
      return mapEvent(stmts.findEventById.get(event.id));
    },

    async listEvents() {
      return stmts.listEvents.all().map(mapEvent);
    },

    async createTier(tier) {
      stmts.insertTier.run(
        tier.id,
        tier.eventId,
        tier.name,
        tier.priceCents,
        tier.capacity,
        tier.sold ?? 0,
        tier.createdAt ?? new Date().toISOString(),
      );
      return mapTier(stmts.findTierById.get(tier.id));
    },

    async findTierById(tierId) {
      return mapTier(stmts.findTierById.get(tierId));
    },

    async listTiersByEventId(eventId) {
      return stmts.listTiersByEventId.all(eventId).map(mapTier);
    },

    async updateTier(tier) {
      stmts.updateTier.run(tier.name, tier.priceCents, tier.capacity, tier.sold, tier.id);
      return mapTier(stmts.findTierById.get(tier.id));
    },

    async reserveSeats(tierId, quantity) {
      const result = stmts.reserveSeats.run(quantity, tierId, quantity);
      if (result.changes === 0) {
        const tier = mapTier(stmts.findTierById.get(tierId));
        if (!tier) {
          throw new DomainError('NOT_FOUND', 'Ticket tier not found');
        }
        const seatsLeft = Math.max(0, tier.capacity - tier.sold);
        const message =
          seatsLeft === 0
            ? `${tier.name} is sold out`
            : `Only ${seatsLeft} ticket(s) left in ${tier.name}`;
        throw new DomainError('SOLD_OUT', message, { seatsLeft });
      }
      return mapTier(stmts.findTierById.get(tierId));
    },

    async releaseSeats(tierId, quantity) {
      stmts.releaseSeats.run(quantity, tierId, quantity);
      return mapTier(stmts.findTierById.get(tierId));
    },

    async createBooking(booking) {
      ensurePlaceholderUser(booking.userId, 'attendee');
      stmts.insertBooking.run(
        booking.id,
        booking.reference,
        booking.userId,
        booking.eventId,
        booking.tierId,
        booking.quantity,
        booking.amountCents,
        booking.status,
        booking.chargeId ?? null,
        booking.createdAt,
        booking.paidAt ?? null,
        booking.cancelledAt ?? null,
      );
      return mapBooking(stmts.findBookingById.get(booking.id));
    },

    async findBookingById(bookingId) {
      return mapBooking(stmts.findBookingById.get(bookingId));
    },

    async findBookingByReference(reference) {
      return mapBooking(stmts.findBookingByReference.get(reference));
    },

    async updateBooking(booking) {
      stmts.updateBooking.run(
        booking.status,
        booking.chargeId ?? null,
        booking.paidAt ?? null,
        booking.cancelledAt ?? null,
        booking.id,
      );
      return mapBooking(stmts.findBookingById.get(booking.id));
    },

    async listBookings() {
      return stmts.listBookings.all().map(mapBooking);
    },

    async enqueueWaitlist(tierId, entry) {
      ensurePlaceholderUser(entry.userId, 'attendee');
      stmts.insertWaitlist.run(
        tierId,
        entry.userId,
        entry.quantity,
        entry.joinedAt ?? new Date().toISOString(),
      );
      const { count } = stmts.countWaitlistByTier.get(tierId);
      return { position: Number(count) };
    },

    async peekWaitlist(tierId) {
      return mapWaitlist(stmts.peekWaitlist.get(tierId));
    },

    async dequeueWaitlist(tierId) {
      const head = stmts.peekWaitlist.get(tierId);
      if (!head) return null;
      stmts.deleteWaitlistById.run(head.id);
      return mapWaitlist(head);
    },

    async listWaitlist(tierId) {
      return stmts.listWaitlist.all(tierId).map(mapWaitlist);
    },
  };
}
