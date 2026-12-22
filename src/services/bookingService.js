import { BOOKING_STATES, assertTransition } from '../domain/bookingStateMachine.js';
import { DomainError } from '../domain/errors.js';
import { newId, referenceCode } from '../domain/ids.js';
import { MAX_TICKETS_PER_BOOKING } from '../domain/inventory.js';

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

export function createBookingService(repository, paymentGateway) {
  if (!repository) {
    throw new TypeError('createBookingService requires a repository');
  }
  if (!paymentGateway || typeof paymentGateway.charge !== 'function') {
    throw new TypeError('createBookingService requires a paymentGateway with charge()');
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

      const seatsLeft = tier.capacity - tier.sold;
      if (seatsLeft < quantity) {
        const message =
          seatsLeft === 0
            ? `${tier.name} is sold out`
            : `Only ${seatsLeft} ticket(s) left in ${tier.name}`;
        throw new DomainError('SOLD_OUT', message, { seatsLeft });
      }

      tier.sold += quantity;
      await repository.updateTier(tier);

      let reference;
      do {
        reference = referenceCode();
      } while (await repository.findBookingByReference(reference));

      const booking = {
        id: newId(),
        reference,
        userId: callerId,
        eventId: event.id,
        tierId: tier.id,
        quantity,
        amountCents: tier.priceCents * quantity,
        status: BOOKING_STATES.PENDING,
        createdAt: new Date().toISOString(),
      };

      return repository.createBooking(booking);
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
      booking.paidAt = new Date().toISOString();
      booking.chargeId = chargeResult.chargeId;

      return repository.updateBooking(booking);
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

      const tier = await repository.findTierById(booking.tierId);
      if (tier) {
        tier.sold = Math.max(0, tier.sold - booking.quantity);
        await repository.updateTier(tier);
      }

      booking.status = BOOKING_STATES.CANCELLED;
      booking.cancelledAt = new Date().toISOString();

      return repository.updateBooking(booking);
    },

    async joinWaitlist(userId, rawInput) {
      const callerId = requireUser(userId);
      const input = requireObject(rawInput);

      if (typeof input.tierId !== 'string' || input.tierId.trim() === '') {
        throw new DomainError('VALIDATION', 'tierId is required');
      }
      const tierId = input.tierId.trim();
      const quantity = validateQuantity(input.quantity ?? 1);

      const tier = await repository.findTierById(tierId);
      if (!tier) {
        throw new DomainError('NOT_FOUND', 'Ticket tier not found');
      }

      const seatsLeft = tier.capacity - tier.sold;
      if (seatsLeft >= quantity) {
        throw new DomainError('NOT_SOLD_OUT', 'Seats are available, so book them instead');
      }

      const { position } = await repository.enqueueWaitlist(tierId, {
        userId: callerId,
        quantity,
        joinedAt: new Date().toISOString(),
      });

      return { tierId, userId: callerId, quantity, position };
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

