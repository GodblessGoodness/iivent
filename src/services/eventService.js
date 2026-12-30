import { DomainError } from '../domain/errors.js';
import { searchEvents } from '../domain/eventSearch.js';
import { newId } from '../domain/ids.js';

function requireUser(userId) {
  if (typeof userId !== 'string' || userId.trim() === '') {
    throw new DomainError('UNAUTHENTICATED', 'Missing x-user-id header');
  }
  return userId.trim();
}

function requireObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new DomainError('VALIDATION', 'Request body must be a JSON object');
  }
  return value;
}

function requireText(value, field) {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new DomainError('VALIDATION', `${field} is required`);
  }
  return value.trim();
}

function requireWholeNumber(value, field, min) {
  if (!Number.isInteger(value) || value < min) {
    throw new DomainError('VALIDATION', `${field} must be a whole number of at least ${min}`);
  }
  return value;
}

function parseOptionalBoolean(value, field) {
  if (value === undefined || value === '') return false;
  if (typeof value === 'boolean') return value;
  if (value === 'true') return true;
  if (value === 'false') return false;
  throw new DomainError('VALIDATION', `${field} must be true or false`);
}

function formatTier(tier) {
  return {
    id: tier.id,
    eventId: tier.eventId,
    name: tier.name,
    priceCents: tier.priceCents,
    capacity: tier.capacity,
    sold: tier.sold,
    seatsLeft: tier.capacity - tier.sold,
  };
}

function toEventSummary(event, tiers) {
  const formattedTiers = tiers.map(formatTier);
  const seatsRemaining = formattedTiers.reduce((total, tier) => total + tier.seatsLeft, 0);

  return {
    id: event.id,
    organizerId: event.organizerId,
    title: event.title,
    city: event.city,
    venue: event.venue,
    startsAt: event.startsAt,
    status: event.status,
    tiers: formattedTiers,
    cheapestPriceCents:
      formattedTiers.length === 0
        ? undefined
        : Math.min(...formattedTiers.map((tier) => tier.priceCents)),
    seatsLeft: seatsRemaining,
  };
}

export function createEventService(repository) {
  if (!repository) {
    throw new TypeError('createEventService requires a repository');
  }

  return {
    async createEvent(userId, rawInput) {
      const organizerId = requireUser(userId);
      const input = requireObject(rawInput);

      const title = requireText(input.title, 'Title');
      const city = requireText(input.city, 'City');
      const venue = input.venue === undefined ? '' : String(input.venue).trim();
      const rawDate = input.startsAt ?? input.date;

      if (typeof rawDate !== 'string' || rawDate.trim() === '') {
        throw new DomainError('VALIDATION', 'startsAt must be a valid date');
      }
      const date = new Date(rawDate.trim());
      if (Number.isNaN(date.getTime())) {
        throw new DomainError('VALIDATION', 'startsAt must be a valid date');
      }

      const event = {
        id: newId(),
        organizerId,
        title,
        city,
        venue,
        startsAt: date.toISOString(),
        status: 'draft',
        tierIds: [],
      };

      return repository.createEvent(event);
    },

    async addTier(userId, eventId, rawInput) {
      const callerId = requireUser(userId);
      const input = requireObject(rawInput);

      const event = await repository.findEventById(eventId);
      if (!event) {
        throw new DomainError('NOT_FOUND', 'Event not found');
      }
      if (event.organizerId !== callerId) {
        throw new DomainError('FORBIDDEN', 'You can only modify your own events');
      }

      const tier = {
        id: newId(),
        eventId: event.id,
        name: requireText(input.name, 'Tier name'),
        priceCents: requireWholeNumber(input.priceCents, 'priceCents', 0),
        capacity: requireWholeNumber(input.capacity, 'capacity', 1),
        sold: 0,
      };

      const saved = await repository.createTier(tier);
      return formatTier(saved);
    },

    async editEvent(userId, eventId, rawInput) {
      const callerId = requireUser(userId);
      const input = requireObject(rawInput);

      const event = await repository.findEventById(eventId);
      if (!event) {
        throw new DomainError('NOT_FOUND', 'Event not found');
      }
      if (event.organizerId !== callerId) {
        throw new DomainError('FORBIDDEN', 'You can only modify your own events');
      }

      if (input.title !== undefined) event.title = requireText(input.title, 'Title');
      if (input.city !== undefined) event.city = requireText(input.city, 'City');
      if (input.venue !== undefined) event.venue = String(input.venue).trim();
      if (input.startsAt !== undefined || input.date !== undefined) {
        const rawDate = input.startsAt ?? input.date;
        if (typeof rawDate !== 'string' || rawDate.trim() === '') {
          throw new DomainError('VALIDATION', 'startsAt must be a valid date');
        }
        const date = new Date(rawDate.trim());
        if (Number.isNaN(date.getTime())) {
          throw new DomainError('VALIDATION', 'startsAt must be a valid date');
        }
        event.startsAt = date.toISOString();
      }

      const updated = await repository.updateEvent(event);
      const tiers = await repository.listTiersByEventId(updated.id);
      return toEventSummary(updated, tiers);
    },

    async publishEvent(userId, eventId) {
      const callerId = requireUser(userId);
      const event = await repository.findEventById(eventId);
      if (!event) {
        throw new DomainError('NOT_FOUND', 'Event not found');
      }
      if (event.organizerId !== callerId) {
        throw new DomainError('FORBIDDEN', 'You can only publish your own events');
      }

      const tiers = await repository.listTiersByEventId(event.id);
      if (tiers.length === 0) {
        throw new DomainError('INVALID_STATE', 'An event must have at least one ticket tier');
      }

      event.status = 'published';
      const updated = await repository.updateEvent(event);
      return toEventSummary(updated, tiers);
    },

    async unpublishEvent(userId, eventId) {
      const callerId = requireUser(userId);
      const event = await repository.findEventById(eventId);
      if (!event) {
        throw new DomainError('NOT_FOUND', 'Event not found');
      }
      if (event.organizerId !== callerId) {
        throw new DomainError('FORBIDDEN', 'You can only unpublish your own events');
      }

      const tiers = await repository.listTiersByEventId(event.id);
      event.status = 'draft';
      const updated = await repository.updateEvent(event);
      return toEventSummary(updated, tiers);
    },

    async listOrganizerEvents(userId) {
      const callerId = requireUser(userId);
      const allEvents = await repository.listEvents();
      const ownEvents = allEvents.filter((event) => event.organizerId === callerId);
      return Promise.all(
        ownEvents.map(async (event) => {
          const tiers = await repository.listTiersByEventId(event.id);
          return toEventSummary(event, tiers);
        }),
      );
    },

    async getEvent(eventId) {
      const event = await repository.findEventById(eventId);
      if (!event) {
        throw new DomainError('NOT_FOUND', 'Event not found');
      }
      const tiers = await repository.listTiersByEventId(event.id);
      return toEventSummary(event, tiers);
    },

    async searchPublishedEvents(query = {}) {
      const allEvents = await repository.listEvents();
      const publishedEvents = allEvents.filter((event) => event.status === 'published');

      const summaries = await Promise.all(
        publishedEvents.map(async (event) => {
          const tiers = await repository.listTiersByEventId(event.id);
          return toEventSummary(event, tiers);
        }),
      );

      const criteria = {};
      if (query.q !== undefined && query.q !== '') criteria.q = String(query.q);
      if (query.city !== undefined && query.city !== '') criteria.city = String(query.city);
      if (query.from !== undefined && query.from !== '') criteria.from = String(query.from);
      if (query.to !== undefined && query.to !== '') criteria.to = String(query.to);

      if (query.maxPriceCents !== undefined && query.maxPriceCents !== '') {
        criteria.maxPriceCents =
          typeof query.maxPriceCents === 'number'
            ? query.maxPriceCents
            : Number(query.maxPriceCents);
      }

      criteria.onlyAvailable = parseOptionalBoolean(query.onlyAvailable, 'onlyAvailable');

      const sortBy = query.sortBy === undefined || query.sortBy === '' ? 'date' : String(query.sortBy);
      return searchEvents(summaries, criteria, sortBy);
    },
  };
}

