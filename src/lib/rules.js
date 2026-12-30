import crypto from 'crypto';

export const MAX_PLAYERS_HARD_CAP = 256;
export const MIN_PLAYERS_ANY_EVENT = 2;
export const ALLOWED_TOURNAMENT_SIZES = Object.freeze([4, 8, 16, 32, 64, 128, 256]);
export const FREE_HOST_SLOTS_LIMIT = 4;

export const DEFAULT_FEE_SPLIT = Object.freeze({
  platformPercent: 18,
  bonusPoolPercent: 2,
  hostPrizePercent: 80,
});

export function validatePlayerCapacity(eventType, maxPlayers) {
  if (!Number.isInteger(maxPlayers)) {
    return { valid: false, error: 'Player capacity must be a whole number.' };
  }
  if (maxPlayers < MIN_PLAYERS_ANY_EVENT) {
    return { valid: false, error: 'Minimum capacity is 2 players.' };
  }
  if (maxPlayers > MAX_PLAYERS_HARD_CAP) {
    return { valid: false, error: 'Maximum capacity across all events is 256 players.' };
  }
  if (eventType === 'tournament' && !ALLOWED_TOURNAMENT_SIZES.includes(maxPlayers)) {
    return {
      valid: false,
      error: 'Tournament bracket sizes must be one of: 4, 8, 16, 32, 64, 128, or 256.',
    };
  }
  return { valid: true };
}

export function generateAccessCode(length = 8) {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = crypto.randomBytes(length);
  let out = '';
  for (let i = 0; i < length; i += 1) {
    out += alphabet[bytes[i] % alphabet.length];
  }
  return out;
}

export function isAccessCodeValid({ code, expectedCode, expiresAt, eventStatus, now = new Date() }) {
  if (!code || !expectedCode) return false;
  if (String(code).trim().toUpperCase() !== String(expectedCode).trim().toUpperCase()) {
    return false;
  }
  if (['completed', 'cancelled'].includes(eventStatus)) {
    return false;
  }
  if (!expiresAt) return false;
  const expiryTime = new Date(expiresAt).getTime();
  if (Number.isNaN(expiryTime) || now.getTime() >= expiryTime) {
    return false;
  }
  return true;
}

export function calculateEntryFeeBreakdown(
  entryFee,
  split = DEFAULT_FEE_SPLIT,
  gatewayPercent = 0,
  gatewayFixedFee = 0
) {
  const baseFee = Number(entryFee);
  if (!Number.isFinite(baseFee) || baseFee < 0) {
    throw new Error('Entry fee must be a non-negative number.');
  }

  const totalPercent = split.platformPercent + split.bonusPoolPercent + split.hostPrizePercent;
  if (Math.abs(totalPercent - 100) > 1e-6) {
    throw new Error('Entry-fee split percentages must sum to 100.');
  }

  const round2 = (n) => Math.round((n + Number.EPSILON) * 100) / 100;

  const platformRevenue = round2((baseFee * split.platformPercent) / 100);
  const participantBonusPool = round2((baseFee * split.bonusPoolPercent) / 100);
  const hostPrizeShare = round2(baseFee - platformRevenue - participantBonusPool);

  const gatewayCharge =
    baseFee === 0
      ? 0
      : round2((baseFee * Number(gatewayPercent || 0)) / 100 + Number(gatewayFixedFee || 0));

  const totalPayable = round2(baseFee + gatewayCharge);

  return {
    entryFee: round2(baseFee),
    platformRevenue,
    participantBonusPool,
    hostPrizeShare,
    gatewayCharge,
    totalPayable,
  };
}

export function calculateZelosPointsDistribution(playerCount) {
  const n = Number(playerCount);
  if (!Number.isInteger(n) || n < 2) {
    throw new Error('Player count N must be an integer of at least 2.');
  }

  const pointsByPosition = new Array(n).fill(0);
  pointsByPosition[n - 1] = 0;

  if (n >= 2) {
    pointsByPosition[n - 2] = 1;
  }

  for (let pos = n - 2; pos >= 3; pos -= 1) {
    const rankFromBottom = n - pos;
    pointsByPosition[pos - 1] = rankFromBottom;
  }

  if (n >= 3) {
    pointsByPosition[2] = Math.max(0, n - 3);
  }

  if (n >= 2) {
    pointsByPosition[1] = Math.max(0, n - 2);
  }

  pointsByPosition[0] = n;

  return pointsByPosition;
}

export function canClaimFreeHostSlot(freeSlotsUsed) {
  return Number.isInteger(freeSlotsUsed) && freeSlotsUsed >= 0 && freeSlotsUsed < FREE_HOST_SLOTS_LIMIT;
}
