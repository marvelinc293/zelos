/**
 * Separate ledger accounting for upfront host prize escrow,
 * entry-fee splits (15% platform / 5% participant bonus pool / 80% host prize),
 * and automated pre-start cancellation refunds.
 */

import { DEFAULT_FEE_SPLIT, calculateEntryFeeBreakdown } from './rules.js';

export function buildEscrowDepositPlan({ eventId, hostId, guaranteedPrizePool, alreadyFunded = false }) {
  const amount = Number(guaranteedPrizePool);
  if (!Number.isFinite(amount) || amount < 0) {
    throw new Error('Guaranteed prize pool must be a non-negative number.');
  }

  return {
    eventId,
    hostId,
    requiredDeposit: amount,
    alreadyFunded: Boolean(alreadyFunded),
    debitAccountType: 'user_wallet',
    creditAccountType: 'prize_escrow',
    scopedToEvent: true,
    separateFromPlatformRevenue: true,
  };
}

export function planEntryFeeSettlement({
  entryFee,
  split = DEFAULT_FEE_SPLIT,
  gatewayPercent = 0,
  gatewayFixedFee = 0,
}) {
  const breakdown = calculateEntryFeeBreakdown(entryFee, split, gatewayPercent, gatewayFixedFee);

  return {
    ...breakdown,
    ledgerAllocations: [
      {
        accountType: 'platform_revenue',
        amount: breakdown.platformRevenue,
      },
      {
        accountType: 'bonus_pool',
        amount: breakdown.participantBonusPool,
      },
      {
        accountType: 'prize_escrow',
        amount: breakdown.hostPrizeShare,
      },
    ],
  };
}

export function planCancellationRefunds({
  eventStatus,
  escrowAmount = 0,
  registrations = [],
}) {
  if (eventStatus !== 'cancelled') {
    throw new Error('Refunds can only be planned for cancelled events.');
  }

  const refunds = [];

  if (Number(escrowAmount) > 0) {
    refunds.push({
      recipientType: 'host',
      sourceAccountType: 'prize_escrow',
      amount: Number(escrowAmount),
      reason: 'Event cancelled before completion; guaranteed prize escrow returned.',
    });
  }

  for (const reg of registrations) {
    if (reg.status === 'registered' && Number(reg.paidAmount || 0) > 0) {
      refunds.push({
        recipientType: 'player',
        userId: reg.user_id,
        amount: Number(reg.paidAmount),
        reason: 'Event cancelled before starting; entry fee refunded.',
      });
    }
  }

  return refunds;
}
