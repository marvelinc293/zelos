/**
 * Match deadline resolution, escalating penalties, and result adjudication helpers.
 */

export function resolveMatchByDeadline({
  submissionA,
  submissionB,
  playerAId,
  playerBId,
  now = new Date(),
  deadline,
}) {
  const expired = !deadline || now.getTime() > new Date(deadline).getTime();

  if (submissionA && submissionB) {
    const sameScore =
      submissionA.claimed_score_a === submissionB.claimed_score_a &&
      submissionA.claimed_score_b === submissionB.claimed_score_b;

    if (sameScore) {
      const sA = submissionA.claimed_score_a;
      const sB = submissionB.claimed_score_b;
      const winnerId = sA > sB ? playerAId : sB > sA ? playerBId : null;
      return {
        status: winnerId ? 'completed' : 'draw',
        score_a: sA,
        score_b: sB,
        winner_id: winnerId,
        nonSubmitters: [],
      };
    }

    return {
      status: 'disputed',
      score_a: null,
      score_b: null,
      winner_id: null,
      nonSubmitters: [],
    };
  }

  if (!expired) {
    return {
      status: 'awaiting_verification',
      score_a: null,
      score_b: null,
      winner_id: null,
      nonSubmitters: [],
    };
  }

  // Deadline passed: single valid screenshot accepted; neither -> draw
  if (submissionA && !submissionB) {
    const sA = submissionA.claimed_score_a;
    const sB = submissionA.claimed_score_b;
    const winnerId = sA > sB ? playerAId : sB > sA ? playerBId : null;
    return {
      status: winnerId ? 'completed' : 'draw',
      score_a: sA,
      score_b: sB,
      winner_id: winnerId,
      nonSubmitters: [playerBId].filter(Boolean),
    };
  }

  if (submissionB && !submissionA) {
    const sA = submissionB.claimed_score_a;
    const sB = submissionB.claimed_score_b;
    const winnerId = sA > sB ? playerAId : sB > sA ? playerBId : null;
    return {
      status: winnerId ? 'completed' : 'draw',
      score_a: sA,
      score_b: sB,
      winner_id: winnerId,
      nonSubmitters: [playerAId].filter(Boolean),
    };
  }

  return {
    status: 'draw',
    score_a: 0,
    score_b: 0,
    winner_id: null,
    nonSubmitters: [playerAId, playerBId].filter(Boolean),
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
