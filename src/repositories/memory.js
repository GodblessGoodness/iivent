import { BOOKING_STATES } from '../domain/bookingStateMachine.js';
import { DomainError } from '../domain/errors.js';
import { newId, referenceCode } from '../domain/ids.js';
import { ACTIVE_WAITLIST_STATUSES, WAITLIST_STATUSES, canPromoteWaiter } from '../domain/waitlist.js';
import { Queue } from '../domain/waitlistQueue.js';

export function createMemoryRepository() {
  const users = new Map();
  const events = new Map();
  const tiers = new Map();
  const bookings = new Map();
  const bookingsByReference = new Map();
  const waitlists = new Map();
  let nextWaitlistId = 1;

  return {
    async createUser(user) {
      for (const existing of users.values()) {
        if (existing.email.toLowerCase() === user.email.toLowerCase()) {
          throw new DomainError('EMAIL_TAKEN', 'An account with this email already exists');
        }
      }
      const record = { ...user, createdAt: user.createdAt ?? new Date().toISOString() };
      users.set(record.id, record);
      return { ...record };
    },

    async findUserById(userId) {
      const record = users.get(userId);
      return record ? { ...record } : null;
    },

    async findUserByEmail(email) {
      for (const user of users.values()) {
        if (user.email.toLowerCase() === email.toLowerCase()) return { ...user };
      }
      return null;
    },

    async listUsers() {
      return Array.from(users.values(), (user) => ({ ...user }));
    },
    async createEvent(event) {
      const record = { ...event, tierIds: [...(event.tierIds ?? [])] };
      events.set(record.id, record);
      return { ...record, tierIds: [...record.tierIds] };
    },

    async findEventById(eventId) {
      const record = events.get(eventId);
      return record ? { ...record, tierIds: [...record.tierIds] } : null;
    },

    async updateEvent(event) {
      const record = { ...event, tierIds: [...(event.tierIds ?? [])] };
      events.set(record.id, record);
      return { ...record, tierIds: [...record.tierIds] };
    },

    async listEvents() {
      return Array.from(events.values(), (event) => ({
        ...event,
        tierIds: [...event.tierIds],
      }));
    },

    async createTier(tier) {
      const record = { ...tier };
      tiers.set(record.id, record);
      waitlists.set(record.id, new Queue());

      const event = events.get(record.eventId);
      if (event && !event.tierIds.includes(record.id)) {
        event.tierIds.push(record.id);
      }
      return { ...record };
    },

    async findTierById(tierId) {
      const record = tiers.get(tierId);
      return record ? { ...record } : null;
    },

    async listTiersByEventId(eventId) {
      const event = events.get(eventId);
      if (!event) return [];
      return event.tierIds
        .map((tierId) => tiers.get(tierId))
        .filter(Boolean)
        .map((tier) => ({ ...tier }));
    },

    async updateTier(tier) {
      const record = { ...tier };
      tiers.set(record.id, record);
      return { ...record };
    },

    async reserveSeats(tierId, quantity) {
      const tier = tiers.get(tierId);
      if (!tier) {
        throw new DomainError('NOT_FOUND', 'Ticket tier not found');
      }
      const seatsLeft = tier.capacity - tier.sold;
      if (seatsLeft < quantity) {
        const message =
          seatsLeft === 0
            ? `${tier.name} is sold out`
            : `Only ${seatsLeft} ticket(s) left in ${tier.name}`;
        throw new DomainError('SOLD_OUT', message, { seatsLeft });
      }
      tier.sold += quantity;
      return { ...tier };
    },

    async releaseSeats(tierId, quantity) {
      const tier = tiers.get(tierId);
      if (!tier) return null;
      tier.sold = Math.max(0, tier.sold - quantity);
      return { ...tier };
    },

    async createBooking(booking) {
      const record = { ...booking };
      bookings.set(record.id, record);
      bookingsByReference.set(record.reference, record);
      return { ...record };
    },

    async findBookingById(bookingId) {
      const record = bookings.get(bookingId);
      return record ? { ...record } : null;
    },

    async findBookingByReference(reference) {
      const record = bookingsByReference.get(reference);
      return record ? { ...record } : null;
    },

    async updateBooking(booking) {
      const record = { ...booking };
      bookings.set(record.id, record);
      bookingsByReference.set(record.reference, record);
      return { ...record };
    },

    async listBookings() {
      return Array.from(bookings.values(), (booking) => ({ ...booking }));
    },

    async listExpiredPendingBookings(nowIso) {
      return Array.from(bookings.values())
        .filter((b) => b.status === BOOKING_STATES.PENDING && b.expiresAt && b.expiresAt <= nowIso)
        .map((b) => ({ ...b }));
    },

    async enqueueWaitlist(tierId, entry) {
      let queue = waitlists.get(tierId);
      if (!queue) {
        queue = new Queue();
        waitlists.set(tierId, queue);
      }
      const record = {
        id: nextWaitlistId++,
        tierId,
        status: WAITLIST_STATUSES.WAITING,
        ...entry,
      };
      queue.enqueue(record);
      const waitingCount = queue.toArray().filter((item) => item.status === WAITLIST_STATUSES.WAITING).length;
      return { position: waitingCount };
    },

    async findActiveWaitlistEntry(tierId, userId) {
      const queue = waitlists.get(tierId);
      if (!queue) return null;
      const entry = queue
        .toArray()
        .find((item) => item.userId === userId && ACTIVE_WAITLIST_STATUSES.has(item.status));
      return entry ? { ...entry } : null;
    },

    async peekWaitlist(tierId) {
      const queue = waitlists.get(tierId);
      if (!queue) return null;
      const entry = queue.toArray().find((item) => item.status === WAITLIST_STATUSES.WAITING);
      return entry ? { ...entry } : null;
    },

    async dequeueWaitlist(tierId) {
      const queue = waitlists.get(tierId);
      const entry = queue?.dequeue();
      return entry ? { ...entry } : null;
    },

    async listWaitlist(tierId) {
      const queue = waitlists.get(tierId);
      return queue ? queue.toArray().map((entry) => ({ ...entry })) : [];
    },

    async listWaitlistByEventId(eventId) {
      const event = events.get(eventId);
      if (!event) return [];
      const results = [];
      for (const tierId of event.tierIds) {
        const queue = waitlists.get(tierId);
        if (!queue) continue;
        for (const entry of queue.toArray()) {
          results.push({ ...entry });
        }
      }
      return results.sort((a, b) => a.id - b.id);
    },

    async markWaitlistClaimedForBooking(bookingId) {
      for (const queue of waitlists.values()) {
        for (const entry of queue.toArray()) {
          if (entry.offeredBookingId === bookingId) {
            entry.status = WAITLIST_STATUSES.CLAIMED;
            return { ...entry };
          }
        }
      }
      return null;
    },

    async cancelBookingAndPromote(bookingId, { nowIso, offerExpiresAt, markOfferAs = WAITLIST_STATUSES.CANCELLED }) {
      const booking = bookings.get(bookingId);
      if (!booking || booking.status !== BOOKING_STATES.PENDING) return null;

      booking.status = BOOKING_STATES.CANCELLED;
      booking.cancelledAt = nowIso;

      const tier = tiers.get(booking.tierId);
      if (tier) {
        tier.sold = Math.max(0, tier.sold - booking.quantity);
      }

      const queue = waitlists.get(booking.tierId);
      let promotion = null;
      if (queue) {
        const items = queue.toArray();
        for (const item of items) {
          if (item.offeredBookingId === bookingId && item.status === WAITLIST_STATUSES.OFFERED) {
            item.status = markOfferAs;
          }
        }
        const head = items.find((item) => item.status === WAITLIST_STATUSES.WAITING);
        if (head && tier && canPromoteWaiter(head, tier.capacity - tier.sold)) {
          tier.sold += head.quantity;
          let reference;
          do {
            reference = referenceCode();
          } while (bookingsByReference.has(reference));
          const newBooking = {
            id: newId(),
            reference,
            userId: head.userId,
            eventId: tier.eventId,
            tierId: tier.id,
            quantity: head.quantity,
            amountCents: tier.priceCents * head.quantity,
            status: BOOKING_STATES.PENDING,
            expiresAt: offerExpiresAt,
            createdAt: nowIso,
          };
          bookings.set(newBooking.id, newBooking);
          bookingsByReference.set(newBooking.reference, newBooking);
          head.status = WAITLIST_STATUSES.OFFERED;
          head.offerExpiresAt = offerExpiresAt;
          head.offeredBookingId = newBooking.id;
          promotion = { waitlistEntry: { ...head }, booking: { ...newBooking } };
        }
      }

      return { cancelledBooking: { ...booking }, promotion };
    },
  };
}

