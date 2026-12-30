import test from 'node:test';
import assert from 'node:assert/strict';
import {
  calculateEntryFeeBreakdown,
  calculateZelosPointsDistribution,
  isAccessCodeValid,
  validatePlayerCapacity,
} from '../lib/rules.js';
import { parseGeminiRefereeResponse, runDeterministicChecks } from '../lib/aiReferee.js';

test('Player limits enforce league range (2-256), tournament sizes, and hard cap 256', () => {
  assert.equal(validatePlayerCapacity('league', 2).valid, true);
  assert.equal(validatePlayerCapacity('league', 73).valid, true);
  assert.equal(validatePlayerCapacity('league', 256).valid, true);
  assert.equal(validatePlayerCapacity('league', 257).valid, false);
  assert.equal(validatePlayerCapacity('league', 1).valid, false);

  for (const sz of [4, 8, 16, 32, 64, 128, 256]) {
    assert.equal(validatePlayerCapacity('tournament', sz).valid, true);
  }
  assert.equal(validatePlayerCapacity('tournament', 6).valid, false);
  assert.equal(validatePlayerCapacity('tournament', 256).valid, true);
});

test('Access code validation rejects expired codes and completed/cancelled events', () => {
  const future = new Date('2026-12-30T12:00:00Z');
  const past = new Date('2026-12-01T12:00:00Z');
  const now = new Date('2026-12-28T14:00:00Z');

  assert.equal(
    isAccessCodeValid({
      code: 'zls88aa',
      expectedCode: 'ZLS88AA',
      expiresAt: future,
      eventStatus: 'open',
      now,
    }),
    true
  );

  assert.equal(
    isAccessCodeValid({
      code: 'ZLS88AA',
      expectedCode: 'ZLS88AA',
      expiresAt: past,
      eventStatus: 'open',
      now,
    }),
    false
  );

  assert.equal(
    isAccessCodeValid({
      code: 'ZLS88AA',
      expectedCode: 'ZLS88AA',
      expiresAt: future,
      eventStatus: 'completed',
      now,
    }),
    false
  );
});

test('Entry-fee split calculates 18% platform / 2% player pool / 80% host plus gateway charge', () => {
  const breakdown = calculateEntryFeeBreakdown(
    1000,
    { platformPercent: 18, bonusPoolPercent: 2, hostPrizePercent: 80 },
    2,
    10
  );

  assert.equal(breakdown.platformRevenue, 180);
  assert.equal(breakdown.participantBonusPool, 20);
  assert.equal(breakdown.hostPrizeShare, 800);
  assert.equal(breakdown.gatewayCharge, 30);
  assert.equal(breakdown.totalPayable, 1030);
});

test('ZELOS Points calculation follows N, N-2, N-3, descending by 1 to 1 and 0', () => {
  // N = 6 -> [6, 4, 3, 2, 1, 0]
  assert.deepEqual(calculateZelosPointsDistribution(6), [6, 4, 3, 2, 1, 0]);

  // N = 2 -> [2, 0]
  assert.deepEqual(calculateZelosPointsDistribution(2), [2, 0]);
});

test('Deterministic checks and Gemini Helium strict JSON parser enforce schema and safety', () => {
  const validBuf = Buffer.from('fake-image-bytes');
  const detPass = runDeterministicChecks({
    fileBuffer: validBuf,
    mimeType: 'image/png',
    fileHash: 'hash_1',
    seenHashes: new Set(),
    deadline: '2027-01-01T00:00:00Z',
    claimedScoreA: 2,
    claimedScoreB: 1,
    now: new Date('2026-12-28T14:00:00Z'),
  });
  assert.equal(detPass.passed, true);

  const detDup = runDeterministicChecks({
    fileBuffer: validBuf,
    mimeType: 'image/png',
    fileHash: 'hash_1',
    seenHashes: new Set(['hash_1']),
    deadline: '2027-01-01T00:00:00Z',
    claimedScoreA: 2,
    claimedScoreB: 1,
    now: new Date('2026-12-28T14:00:00Z'),
  });
  assert.equal(detDup.passed, false);

  const parsed = parseGeminiRefereeResponse(
    JSON.stringify({
      status: 'approved',
      confidence: 0.94,
      extracted_score: { player_a: 2, player_b: 1 },
      checks: {
        game_ui_consistent: true,
        score_matches: true,
        possible_manipulation: false,
      },
      reason: 'Scoreboard clearly shows 2-1 victory.',
    })
  );
  assert.equal(parsed.status, 'approved');
  assert.equal(parsed.confidence, 0.94);

  // If manipulation is flagged, never allow approved
  const guarded = parseGeminiRefereeResponse(
    JSON.stringify({
      status: 'approved',
      confidence: 0.99,
      extracted_score: { player_a: 3, player_b: 0 },
      checks: {
        game_ui_consistent: true,
        score_matches: true,
        possible_manipulation: true,
      },
      reason: 'Edited pixels detected near score.',
    })
  );
  assert.equal(guarded.status, 'disputed');

  assert.throws(() => parseGeminiRefereeResponse('not json'));
});
