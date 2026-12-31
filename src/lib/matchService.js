/**
 * Match deadline resolution, escalating penalties, and result adjudication helpers.
 */

export function normalizePlayerScore({ userId, playerAId, ownScore, opponentScore }) {
  if (userId !== playerAId) return { scoreA: Number(opponentScore), scoreB: Number(ownScore) };
  return { scoreA: Number(ownScore), scoreB: Number(opponentScore) };
}

export function resolveMatchByDeadline({
  submissionA,
  submissionB,
  playerAId,
  playerBId,
  now = new Date(),
  deadline,
}) {
  const expired = Boolean(deadline) && now.getTime() >= new Date(deadline).getTime();
  if (!expired) {
    return { status: 'awaiting_verification', score_a: null, score_b: null, winner_id: null, nonSubmitters: [] };
  }

  // The route stores scores in canonical Player A / Player B order.
  // A missing submission or disagreement is never converted into a win or draw.
  if (submissionA && submissionB) {
    const sameScore =
      Number(submissionA.claimed_score_a) === Number(submissionB.claimed_score_a) &&
      Number(submissionA.claimed_score_b) === Number(submissionB.claimed_score_b);
    if (sameScore) {
      const scoreA = Number(submissionA.claimed_score_a);
      const scoreB = Number(submissionA.claimed_score_b);
      const winnerId = scoreA > scoreB ? playerAId : scoreB > scoreA ? playerBId : null;
      return {
        status: winnerId ? 'completed' : 'draw',
        score_a: scoreA,
        score_b: scoreB,
        winner_id: winnerId,
        nonSubmitters: [],
      };
    }
  }

  const nonSubmitters = [];
  if (!submissionA && playerAId) nonSubmitters.push(playerAId);
  if (!submissionB && playerBId) nonSubmitters.push(playerBId);
  return {
    status: 'disputed',
    score_a: null,
    score_b: null,
    winner_id: null,
    nonSubmitters,
  };
}

export function computeNextPenalty(currentPenaltyLevel, now = new Date()) {
  const nextLevel = Number(currentPenaltyLevel || 0) + 1;

  if (nextLevel === 1) {
    return {
      nextPenaltyLevel: 1,
      level: 'warning',
      suspendedUntil: null,
      expiresAt: null,
      reason: 'First missed match result submission deadline: formal warning issued.',
    };
  }

  if (nextLevel === 2) {
    const banUntil = new Date(now.getTime() + 3 * 60 * 60 * 1000);
    return {
      nextPenaltyLevel: 2,
      level: 'temp_ban_3h',
      suspendedUntil: banUntil,
      expiresAt: banUntil,
      reason: 'Repeat missed submission deadline: 3-hour temporary match ban applied.',
    };
  }

  const suspensionUntil = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);
  return {
    nextPenaltyLevel: nextLevel,
    level: 'suspension',
    suspendedUntil: suspensionUntil,
    expiresAt: suspensionUntil,
    reason: 'Repeated non-submission severity reached: account suspended pending review.',
  };
}
