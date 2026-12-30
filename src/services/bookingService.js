import { BOOKING_STATES, assertTransition } from '../domain/bookingStateMachine.js';
import { DomainError } from '../domain/errors.js';
import { newId, referenceCode } from '../domain/ids.js';
import { MAX_TICKETS_PER_BOOKING } from '../domain/inventory.js';
import {
  DEFAULT_HOLD_DURATION_MS,
  DEFAULT_OFFER_DURATION_MS,
  WAITLIST_STATUSES,
} from '../domain/waitlist.js';

function requireUser(userId) {
  if (typeof userId !== 'string' || userId.trim() === '') {
    throw new DomainError('UNAUTHENTICATED', 'Missing x-user-id header');
  }
  return userId.trim();
}

function requireObject(value, allowUndefined = false) {
  if (value === undefined && allowUndefined) return {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new DomainError('VALIDATION', 'Request body must be a JSON object');
  }
  return value;
}

function validateQuantity(quantity) {
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > MAX_TICKETS_PER_BOOKING) {
    throw new DomainError('VALIDATION', `quantity must be between 1 and ${MAX_TICKETS_PER_BOOKING}`);
  }
  return quantity;
}

async function findBookingByKey(repository, referenceOrId) {
  const byRef = await repository.findBookingByReference(referenceOrId);
  if (byRef) return byRef;
  return repository.findBookingById(referenceOrId);
}

export function createBookingService(
  repository,
  paymentGateway,
  {
    now = () => new Date(),
    holdDurationMs = DEFAULT_HOLD_DURATION_MS,
    offerDurationMs = DEFAULT_OFFER_DURATION_MS,
  } = {},
) {
  if (!repository) {
    throw new TypeError('createBookingService requires a repository');
  }
  if (!paymentGateway || typeof paymentGateway.charge !== 'function') {
    throw new TypeError('createBookingService requires a paymentGateway with charge()');
  }

  function currentTimestamps(atTime = now()) {
    const baseMs = atTime.getTime();
    return {
      nowIso: new Date(baseMs).toISOString(),
      holdExpiresAt: new Date(baseMs + holdDurationMs).toISOString(),
      offerExpiresAt: new Date(baseMs + offerDurationMs).toISOString(),
    };
  }

  return {
    async bookTickets(userId, rawInput) {
      const callerId = requireUser(userId);
      const input = requireObject(rawInput);

      if (typeof input.tierId !== 'string' || input.tierId.trim() === '') {
        throw new DomainError('VALIDATION', 'tierId is required');
      }
      const tierId = input.tierId.trim();
      const quantity = validateQuantity(input.quantity);

      const tier = await repository.findTierById(tierId);
      if (!tier) {
        throw new DomainError('NOT_FOUND', 'Ticket tier not found');
      }

      const event = await repository.findEventById(tier.eventId);
      if (!event) {
        throw new DomainError('NOT_FOUND', 'Event not found');
      }
      if (event.status !== 'published') {
        throw new DomainError('INVALID_STATE', 'Cannot book tickets for an unpublished event');
      }

      const updatedTier = await repository.reserveSeats(tier.id, quantity);

      let reference;
      do {
        reference = referenceCode();
      } while (await repository.findBookingByReference(reference));

      const { nowIso, holdExpiresAt } = currentTimestamps();
      const booking = {
        id: newId(),
        reference,
        userId: callerId,
        eventId: event.id,
        tierId: updatedTier.id,
        quantity,
        amountCents: updatedTier.priceCents * quantity,
        status: BOOKING_STATES.PENDING,
        expiresAt: holdExpiresAt,
        createdAt: nowIso,
      };

      try {
        return await repository.createBooking(booking);
      } catch (error) {
        await repository.releaseSeats(updatedTier.id, quantity);
        throw error;
      }
    },

    async payBooking(userId, referenceOrId, rawInput) {
      const callerId = requireUser(userId);
      const input = requireObject(rawInput, true);

      const booking = await findBookingByKey(repository, referenceOrId);
      if (!booking) {
        throw new DomainError('NOT_FOUND', 'Booking not found');
      }

      if (booking.userId !== callerId) {
        throw new DomainError('FORBIDDEN', 'You can only pay for your own booking');
      }

      const atTime = now();
      if (
        booking.status === BOOKING_STATES.PENDING &&
        booking.expiresAt &&
        atTime.getTime() >= new Date(booking.expiresAt).getTime()
      ) {
        const { nowIso, offerExpiresAt } = currentTimestamps(atTime);
        await repository.cancelBookingAndPromote(booking.id, {
          nowIso,
          offerExpiresAt,
          markOfferAs: WAITLIST_STATUSES.EXPIRED,
        });
        throw new DomainError(
          'BOOKING_EXPIRED',
          'Booking reservation has expired and seats have been released',
        );
      }

      assertTransition(booking.status, BOOKING_STATES.PAID);

      const outcome = input.decline === true ? 'decline' : input.outcome ?? 'success';
      const chargeResult = await paymentGateway.charge({
        amountCents: booking.amountCents,
        reference: booking.reference,
        outcome,
      });

      if (!chargeResult.approved) {
        throw new DomainError('PAYMENT_DECLINED', chargeResult.message || 'Payment was declined');
      }

      booking.status = BOOKING_STATES.PAID;
      booking.paidAt = atTime.toISOString();
      booking.chargeId = chargeResult.chargeId;

      const updated = await repository.updateBooking(booking);
      await repository.markWaitlistClaimedForBooking(booking.id);
      return updated;
    },

    async cancelBooking(userId, referenceOrId) {
      const callerId = requireUser(userId);

      const booking = await findBookingByKey(repository, referenceOrId);
      if (!booking) {
        throw new DomainError('NOT_FOUND', 'Booking not found');
      }

      if (booking.userId !== callerId) {
        throw new DomainError('FORBIDDEN', 'You can only cancel your own booking');
      }

      if (booking.status === BOOKING_STATES.PAID) {
        throw new DomainError('INVALID_STATE', 'Paid bookings cannot be cancelled yet');
      }

      assertTransition(booking.status, BOOKING_STATES.CANCELLED);

      const { nowIso, offerExpiresAt } = currentTimestamps();
      const result = await repository.cancelBookingAndPromote(booking.id, {
        nowIso,
        offerExpiresAt,
        markOfferAs: WAITLIST_STATUSES.CANCELLED,
      });

      if (!result) {
        throw new DomainError('INVALID_TRANSITION', 'Booking could not be cancelled');
      }

      return result.cancelledBooking;
    },

    async joinWaitlist(userId, rawInput, expectedEventId = undefined) {
      const callerId = requireUser(userId);
      const input = requireObject(rawInput);

      if (typeof input.tierId !== 'string' || input.tierId.trim() === '') {
        throw new DomainError('VALIDATION', 'tierId is required');
      }
      const tierId = input.tierId.trim();
      const quantity = validateQuantity(input.quantity ?? 1);

      const tier = await repository.findTierById(tierId);
      if (!tier || (expectedEventId && tier.eventId !== expectedEventId)) {
        throw new DomainError('NOT_FOUND', 'Ticket tier not found');
      }

      const seatsLeft = tier.capacity - tier.sold;
      if (seatsLeft >= quantity) {
        throw new DomainError('NOT_SOLD_OUT', 'Seats are available, so book them instead');
      }

      const existing = await repository.findActiveWaitlistEntry(tierId, callerId);
      if (existing) {
        throw new DomainError(
          'ALREADY_ON_WAITLIST',
          'You already have an active waitlist entry for this tier',
        );
      }

      const { position } = await repository.enqueueWaitlist(tierId, {
        userId: callerId,
        quantity,
        joinedAt: now().toISOString(),
      });

      return {
        tierId,
        eventId: tier.eventId,
        userId: callerId,
        quantity,
        status: WAITLIST_STATUSES.WAITING,
        position,
      };
    },

    async listWaitlistByTier(tierId) {
      if (typeof tierId !== 'string' || tierId.trim() === '') {
        throw new DomainError('VALIDATION', 'tierId is required');
      }
      const tier = await repository.findTierById(tierId.trim());
      if (!tier) {
        throw new DomainError('NOT_FOUND', 'Ticket tier not found');
      }
      return repository.listWaitlist(tier.id);
    },

    async listWaitlistByEvent(eventId, tierId = undefined) {
      const event = await repository.findEventById(eventId);
      if (!event) {
        throw new DomainError('NOT_FOUND', 'Event not found');
      }
      if (tierId) {
        const tier = await repository.findTierById(tierId);
        if (!tier || tier.eventId !== event.id) {
          throw new DomainError('NOT_FOUND', 'Ticket tier not found');
        }
        return repository.listWaitlist(tier.id);
      }
      return repository.listWaitlistByEventId(event.id);
    },

    async expirePendingBookings(overrideNow) {
      const atTime = overrideNow ?? now();
      const { nowIso, offerExpiresAt } = currentTimestamps(atTime);
      const expired = await repository.listExpiredPendingBookings(nowIso);

      let expiredCount = 0;
      const promoted = [];

      for (const booking of expired) {
        const result = await repository.cancelBookingAndPromote(booking.id, {
          nowIso,
          offerExpiresAt,
          markOfferAs: WAITLIST_STATUSES.EXPIRED,
        });
        if (!result) continue;
        expiredCount += 1;
        if (result.promotion) {
          promoted.push(result.promotion);
        }
      }

      return { expiredCount, promoted };
    },

    async listBookingsByUser(userId) {
      const callerId = requireUser(userId);
      const all = await repository.listBookings();
      return all.filter((booking) => booking.userId === callerId);
    },

    async getBooking(userId, referenceOrId) {
      const callerId = requireUser(userId);
      const booking = await findBookingByKey(repository, referenceOrId);
      if (!booking) {
        throw new DomainError('NOT_FOUND', 'Booking not found');
      }
      if (booking.userId !== callerId) {
        throw new DomainError('FORBIDDEN', 'You can only view your own booking');
      }
      return booking;
    },
  };
}
