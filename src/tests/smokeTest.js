// src/tests/smokeTest.js — End-to-end logic check for ZELOS core modules

import {
  calculateFeeSplit,
  isValidAccessCode,
  validateEventSize,
} from '../lib/rules.js';
import {
  generateRoundOnePairings,
  resolveMatchStandings,
} from '../lib/bracket.js';
import { applyMatchOverride } from '../lib/matchService.js';

function assert(condition, message) {
  if (!condition) {
    throw new Error(`FAILED: ${message}`);
  }
  console.log(`PASS: ${message}`);
}

console.log('--- Running ZELOS Core Smoke Test ---');

// 1. Test rules.js
assert(validateEventSize(8).valid === true, 'Valid event size (8) accepted');
assert(validateEventSize(1).valid === false, 'Invalid event size (1) rejected');
assert(isValidAccessCode('ZELOS-AB12CD') === true, 'Valid access code accepted');
assert(isValidAccessCode('BAD-CODE') === false, 'Invalid access code rejected');

const split = calculateFeeSplit(100);
assert(
  split.platformFee === 15 && split.bonusPool === 5 && split.hostPayout === 80,
  'Fee split calculates 15 / 5 / 80 accurately'
);

// 2. Test bracket.js
const entries = [
  { player_handle: 'alpha', win_streak: 2 },
  { player_handle: 'bravo', win_streak: 0 },
  { player_handle: 'charlie', win_streak: 1 },
];

const pairings = generateRoundOnePairings(entries);
assert(pairings.length === 2, 'Odd player count (3) produces 2 pairings');
assert(
  pairings.some((p) => p.isBye && p.autoWinnerHandle),
  'Odd player count assigns a bye with an auto-winner'
);

const standings = resolveMatchStandings({
  playerA: entries[0],
  playerB: entries[1],
  winnerHandle: 'alpha',
  isFinalMatch: true,
});
assert(
  standings.playerA.winStreak === 3 && standings.playerB.winStreak === 0,
  'Win streaks update properly after match resolution'
);
assert(
  standings.playerA.pointsEarned > standings.playerB.pointsEarned,
  'Winner earns more ZELOS Points than loser'
);

// 3. Test matchService.js (human-in-the-loop override path)
const overrideResult = applyMatchOverride({
  match: { id: 101 },
  aiResult: { model: 'gemini-helium', decision: 'NEEDS_REVIEW', confidence: 0.62 },
  playerA: entries[0],
  playerB: entries[1],
  overrideDecision: 'APPROVED',
  overrideWinnerHandle: 'alpha',
  reviewerId: 'mod_01',
  reason: 'Scoreboard confirmed manually from full-resolution capture.',
  isFinalMatch: false,
});

assert(overrideResult.status === 'COMPLETED', 'Override sets match status to COMPLETED');
assert(overrideResult.overrideLog.overriddenBy === 'mod_01', 'Override logs reviewer ID');
assert(overrideResult.standings !== null, 'Approved override computes final standings');

console.log('--- All ZELOS core checks passed ---');
