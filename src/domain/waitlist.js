export const WAITLIST_STATUSES = Object.freeze({
  WAITING: 'waiting',
  OFFERED: 'offered',
  CLAIMED: 'claimed',
  EXPIRED: 'expired',
  CANCELLED: 'cancelled',
});

export const ACTIVE_WAITLIST_STATUSES = new Set([
  WAITLIST_STATUSES.WAITING,
  WAITLIST_STATUSES.OFFERED,
]);

export const DEFAULT_HOLD_DURATION_MS = 10 * 60 * 1000; // 10 minutes
export const DEFAULT_OFFER_DURATION_MS = 10 * 60 * 1000; // 10 minutes

// Strict FIFO helper: only consider the head waiter and ensure full quantity fits.
export function canPromoteWaiter(entry, seatsLeft) {
  if (!entry || entry.status !== WAITLIST_STATUSES.WAITING) {
    return false;
  }
  return seatsLeft >= entry.quantity;
}
