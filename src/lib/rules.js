// src/lib/rules.js — Core business rules for ZELOS tournaments

export const MIN_EVENT_SIZE = 2;
export const MAX_EVENT_SIZE = 256;

export const FEE_SPLITS = {
  platform: 0.15,
  bonus: 0.05,
  host: 0.8,
};

const ACCESS_CODE_REGEX = /^ZELOS-[A-Z0-9]{6}$/;

/**
 * Validates whether an event participant count is within allowed bounds (2-256).
 */
export function validateEventSize(participantCount) {
  const count = Number(participantCount);
  if (!Number.isInteger(count) || count < MIN_EVENT_SIZE || count > MAX_EVENT_SIZE) {
    return {
      valid: false,
      error: `Event size must be an integer between ${MIN_EVENT_SIZE} and ${MAX_EVENT_SIZE}.`,
    };
  }
  return { valid: true, size: count };
}

/**
 * Calculates entry fee split: 15% platform, 5% bonus pool, 80% host.
 */
export function calculateFeeSplit(totalPot) {
  const amount = Number(totalPot);
  if (!Number.isFinite(amount) || amount < 0) {
    throw new Error('totalPot must be a non-negative number.');
  }

  const platformFee = roundCurrency(amount * FEE_SPLITS.platform);
  const bonusPool = roundCurrency(amount * FEE_SPLITS.bonus);
  const hostPayout = roundCurrency(amount - platformFee - bonusPool);

  return {
    totalPot: roundCurrency(amount),
    platformFee,
    bonusPool,
    hostPayout,
  };
}

/**
 * Validates a ZELOS-XXXXXX access code format.
 */
export function isValidAccessCode(code) {
  if (typeof code !== 'string') return false;
  return ACCESS_CODE_REGEX.test(code.trim().toUpperCase());
}

/**
 * Computes remaining free slots for an event.
 */
export function getRemainingFreeSlots(maxFreeSlots, claimedFreeSlots) {
  const maxSlots = Math.max(0, Number(maxFreeSlots) || 0);
  const claimed = Math.max(0, Number(claimedFreeSlots) || 0);
  return Math.max(0, maxSlots - claimed);
}

/**
 * Calculates ZELOS Points earned from a match outcome.
 */
export function calculateZelosPoints({ won = false, placement = null, streak = 0 }) {
  let points = won ? 100 : 25;

  if (placement === 1) points += 150;
  else if (placement === 2) points += 75;
  else if (placement === 3) points += 40;

  const safeStreak = Math.max(0, Number(streak) || 0);
  points += Math.min(safeStreak, 10) * 10;

  return points;
}

function roundCurrency(value) {
  return Math.round(value * 100) / 100;
}
