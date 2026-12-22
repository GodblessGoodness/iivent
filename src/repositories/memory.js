import { Queue } from '../domain/waitlistQueue.js';

export function createMemoryRepository() {
  const events = new Map();
  const tiers = new Map();
  const bookings = new Map();
  const bookingsByReference = new Map();
  const waitlists = new Map();

  return {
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

    async enqueueWaitlist(tierId, entry) {
      let queue = waitlists.get(tierId);
      if (!queue) {
        queue = new Queue();
        waitlists.set(tierId, queue);
      }
      queue.enqueue({ ...entry });
      return { position: queue.size };
    },

    async peekWaitlist(tierId) {
      const queue = waitlists.get(tierId);
      const entry = queue?.peek();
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
  };
}

