import { newId } from '../domain/ids.js';

export function createMockPaymentGateway() {
  return {
    async charge({ amountCents, reference, outcome = 'success' }) {
      const normalized = String(outcome).trim().toLowerCase();
      if (normalized === 'decline' || normalized === 'declined') {
        return {
          approved: false,
          code: 'PAYMENT_DECLINED',
          message: 'Mock payment was declined',
        };
      }

      return {
        approved: true,
        chargeId: `chg_${newId()}`,
        amountCents,
        reference,
      };
    },
  };
}

