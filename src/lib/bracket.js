// src/lib/bracket.js — Bracket generation and match resolution for ZELOS

import { calculateZelosPoints, validateEventSize } from './rules.js';

/**
 * Generates initial round 1 pairings from a list of tournament entries.
 * If there is an odd number of players, the last player receives a bye.
 */
export function generateRoundOnePairings(entries = []) {
  const sizeCheck = validateEventSize(entries.length);
  if (!sizeCheck.valid) {
    throw new Error(sizeCheck.error);
  }

  const shuffled = [...entries];
  for (let i = shuffled.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }

  const pairings = [];
  for (let i = 0; i < shuffled.length; i += 2) {
    const playerA = shuffled[i];
    const playerB = shuffled[i + 1] || null;

    pairings.push({
      roundNumber: 1,
      playerAHandle: playerA.player_handle,
      playerBHandle: playerB ? playerB.player_handle : null,
      isBye: !playerB,
      autoWinnerHandle: !playerB ? playerA.player_handle : null,
    });
  }

  return pairings;
}

/**
 * Computes updated points and win streaks for both players after a finalized match.
 */
export function resolveMatchStandings({
  playerA,
  playerB,
  winnerHandle,
  isFinalMatch = false,
}) {
  if (!winnerHandle) {
    throw new Error('winnerHandle is required to resolve match standings.');
  }

  const aWon = playerA.player_handle === winnerHandle;
  const bWon = playerB && playerB.player_handle === winnerHandle;

  if (!aWon && !bWon) {
    throw new Error('Winner handle does not match a participant in this match.');
  }

  const nextAStreak = aWon ? (playerA.win_streak || 0) + 1 : 0;
  const updatedA = {
    playerHandle: playerA.player_handle,
    won: aWon,
    winStreak: nextAStreak,
    pointsEarned: calculateZelosPoints({
      won: aWon,
      placement: isFinalMatch ? (aWon ? 1 : 2) : null,
      streak: nextAStreak,
    }),
  };

  if (!playerB) {
    return { playerA: updatedA, playerB: null };
  }

  const nextBStreak = bWon ? (playerB.win_streak || 0) + 1 : 0;
  const updatedB = {
    playerHandle: playerB.player_handle,
    won: bWon,
    winStreak: nextBStreak,
    pointsEarned: calculateZelosPoints({
      won: bWon,
      placement: isFinalMatch ? (bWon ? 1 : 2) : null,
      streak: nextBStreak,
    }),
  };

  return { playerA: updatedA, playerB: updatedB };
}
