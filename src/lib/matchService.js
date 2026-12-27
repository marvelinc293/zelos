// src/lib/matchService.js — Match submission, verification, and review service for ZELOS

import { createHumanOverrideLog, verifyMatchScreenshot } from './aiReferee.js';
import { resolveMatchStandings } from './bracket.js';

/**
 * Submits match evidence, runs AI Referee verification, and resolves standings if auto-approved.
 */
export async function processMatchSubmission({
  apiKey,
  match,
  playerA,
  playerB = null,
  base64Image,
  mimeType = 'image/png',
  gameContext,
  isFinalMatch = false,
}) {
  if (!match?.id) {
    throw new Error('Valid match record with id is required.');
  }
  if (!playerA?.player_handle) {
    throw new Error('playerA with player_handle is required.');
  }

  const expectedPlayers = [playerA.player_handle, playerB?.player_handle].filter(Boolean);

  const aiResult = await verifyMatchScreenshot({
    apiKey,
    base64Image,
    mimeType,
    matchContext: {
      gameName: gameContext?.gameName,
      matchFormat: gameContext?.matchFormat,
      verificationInstructions: gameContext?.verificationInstructions,
      expectedPlayers,
      minConfidence: gameContext?.minConfidence ?? 0.75,
    },
  });

  const proposedWinner = aiResult.winnerHandle || match.reported_winner_handle || null;

  if (aiResult.decision === 'APPROVED' && proposedWinner) {
    const standings = resolveMatchStandings({
      playerA,
      playerB,
      winnerHandle: proposedWinner,
      isFinalMatch,
    });

    return {
      matchId: match.id,
      status: 'COMPLETED',
      finalDecision: 'APPROVED',
      finalWinnerHandle: proposedWinner,
      scoreSummary: aiResult.scoreSummary || match.score_summary || '',
      aiResult,
      standings,
      overrideLog: null,
    };
  }

  return {
    matchId: match.id,
    status: 'PENDING_REVIEW',
    finalDecision: aiResult.decision === 'REJECTED' ? 'REJECTED' : 'NEEDS_REVIEW',
    finalWinnerHandle: null,
    scoreSummary: aiResult.scoreSummary || match.score_summary || '',
    aiResult,
    standings: null,
    overrideLog: null,
  };
}

/**
 * Applies a human-in-the-loop decision to a match and computes standings if approved.
 */
export function applyMatchOverride({
  match,
  aiResult,
  playerA,
  playerB = null,
  overrideDecision,
  overrideWinnerHandle = null,
  reviewerId,
  reason,
  isFinalMatch = false,
}) {
  if (!match?.id) {
    throw new Error('Valid match record with id is required.');
  }

  const allowedDecisions = ['APPROVED', 'REJECTED', 'DISPUTED'];
  if (!allowedDecisions.includes(overrideDecision)) {
    throw new Error(`Invalid overrideDecision. Expected one of: ${allowedDecisions.join(', ')}`);
  }

  const overrideLog = createHumanOverrideLog({
    matchId: match.id,
    aiResult,
    overrideDecision,
    overrideWinnerHandle,
    reviewerId,
    reason,
  });

  const standings =
    overrideDecision === 'APPROVED' && overrideWinnerHandle
      ? resolveMatchStandings({
          playerA,
          playerB,
          winnerHandle: overrideWinnerHandle,
          isFinalMatch,
        })
      : null;

  return {
    matchId: match.id,
    status: overrideDecision === 'APPROVED' ? 'COMPLETED' : overrideDecision,
    finalDecision: overrideDecision,
    finalWinnerHandle: overrideDecision === 'APPROVED' ? overrideWinnerHandle : null,
    aiResult: aiResult || null,
    standings,
    overrideLog,
  };
}
