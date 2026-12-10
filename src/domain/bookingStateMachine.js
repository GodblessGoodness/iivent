import { DomainError } from './errors.js';

export const BOOKING_STATES = Object.freeze({
  PENDING: 'pending',
  PAID: 'paid',
  CANCELLED: 'cancelled',
  REFUNDED: 'refunded',
  CHECKED_IN: 'checked_in',
});

export const FINAL_STATES = new Set([
  BOOKING_STATES.CANCELLED,
  BOOKING_STATES.REFUNDED,
  BOOKING_STATES.CHECKED_IN,
]);

export const ALLOWED_TRANSITIONS = new Map([
  [BOOKING_STATES.PENDING, new Set([BOOKING_STATES.PAID, BOOKING_STATES.CANCELLED])],
  [
    BOOKING_STATES.PAID,
    new Set([BOOKING_STATES.CHECKED_IN, BOOKING_STATES.REFUNDED, BOOKING_STATES.CANCELLED]),
  ],
  [BOOKING_STATES.CANCELLED, new Set()],
  [BOOKING_STATES.REFUNDED, new Set()],
  [BOOKING_STATES.CHECKED_IN, new Set()],
]);

export function canTransition(fromState, toState) {
  const allowed = ALLOWED_TRANSITIONS.get(fromState);
  return allowed ? allowed.has(toState) : false;
}

export function assertTransition(fromState, toState) {
  if (!canTransition(fromState, toState)) {
    throw new DomainError(
      'INVALID_TRANSITION',
      `Cannot transition booking from '${fromState}' to '${toState}'`,
      { fromState, toState },
    );
  }
}

