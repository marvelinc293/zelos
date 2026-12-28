import crypto from 'crypto';
import { env } from '../config/env.js';

export const ALLOWED_IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp']);
export const ALLOWED_AI_STATUSES = new Set(['approved', 'needs_review', 'rejected', 'disputed']);

export function computeFileHash(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

export function runDeterministicChecks({
  fileBuffer,
  mimeType,
  maxBytes = env.maxUploadBytes,
  fileHash,
  seenHashes = new Set(),
  deadline,
  claimedScoreA,
  claimedScoreB,
  now = new Date(),
}) {
  const failures = [];

  if (!fileBuffer || !Buffer.isBuffer(fileBuffer) || fileBuffer.length === 0) {
    failures.push('Missing or empty screenshot file.');
  } else if (fileBuffer.length > maxBytes) {
    failures.push(`Screenshot exceeds maximum allowed size of ${maxBytes} bytes.`);
  }

  if (!mimeType || !ALLOWED_IMAGE_MIMES.has(mimeType.toLowerCase())) {
    failures.push('Unsupported screenshot format. Allowed types: PNG, JPEG, WEBP.');
  }

  if (fileHash && seenHashes.has(fileHash)) {
    failures.push('Duplicate screenshot detected.');
  }

  if (deadline) {
    const deadlineMs = new Date(deadline).getTime();
    if (!Number.isNaN(deadlineMs) && now.getTime() > deadlineMs) {
      failures.push('Submission deadline has passed.');
    }
  }

  if (
    !Number.isInteger(claimedScoreA) ||
    !Number.isInteger(claimedScoreB) ||
    claimedScoreA < 0 ||
    claimedScoreB < 0
  ) {
    failures.push('Claimed scores must be non-negative integers.');
  }

  return {
    passed: failures.length === 0,
    failures,
  };
}

export function parseGeminiRefereeResponse(rawText) {
  if (!rawText || typeof rawText !== 'string') {
    throw new Error('Empty AI referee response.');
  }

  const trimmed = rawText.trim();
  const jsonMatch = trimmed.match(/\{[\s\S]*\}/);
  if (!jsonMatch) {
    throw new Error('AI referee response did not contain a valid JSON object.');
  }

  let parsed;
  try {
    parsed = JSON.parse(jsonMatch[0]);
  } catch {
    throw new Error('Failed to parse AI referee JSON.');
  }

  if (!parsed || typeof parsed !== 'object') {
    throw new Error('AI referee payload must be an object.');
  }

  if (!ALLOWED_AI_STATUSES.has(parsed.status)) {
    throw new Error(`Invalid AI verdict status: ${String(parsed.status)}`);
  }

  const confidence = Number(parsed.confidence);
  if (!Number.isFinite(confidence) || confidence < 0 || confidence > 1) {
    throw new Error('AI confidence must be a number between 0.0 and 1.0.');
  }

  const extScore = parsed.extracted_score;
  if (!extScore || typeof extScore !== 'object') {
    throw new Error('Missing extracted_score object in AI response.');
  }

  const validScoreVal = (v) => v === null || (typeof v === 'number' && Number.isInteger(v) && v >= 0);
  if (!validScoreVal(extScore.player_a) || !validScoreVal(extScore.player_b)) {
    throw new Error('Invalid extracted_score values.');
  }

  const checks = parsed.checks;
  if (
    !checks ||
    typeof checks.game_ui_consistent !== 'boolean' ||
    typeof checks.score_matches !== 'boolean' ||
    typeof checks.possible_manipulation !== 'boolean'
  ) {
    throw new Error('Invalid or incomplete checks object in AI response.');
  }

  if (typeof parsed.reason !== 'string' || parsed.reason.trim().length === 0) {
    throw new Error('AI response requires a non-empty reason string.');
  }

  // Never allow AI to claim approved if manipulation is flagged or UI/score failed
  let finalStatus = parsed.status;
  if (finalStatus === 'approved' && (checks.possible_manipulation || !checks.game_ui_consistent || !checks.score_matches)) {
    finalStatus = checks.possible_manipulation ? 'disputed' : 'needs_review';
  }

  return {
    status: finalStatus,
    confidence: Math.round(confidence * 1000) / 1000,
    extracted_score: {
      player_a: extScore.player_a,
      player_b: extScore.player_b,
    },
    checks: {
      game_ui_consistent: checks.game_ui_consistent,
      score_matches: checks.score_matches,
      possible_manipulation: checks.possible_manipulation,
    },
    reason: parsed.reason.trim().slice(0, 300),
  };
}

export async function verifyMatchScreenshotWithHelium({
  gameName,
  matchFormat,
  verificationInstructions,
  playerAClaim,
  playerBClaim,
  imageBuffer,
  mimeType,
}) {
  if (!env.geminiApiKey) {
    return {
      status: 'needs_review',
      confidence: 0,
      extracted_score: { player_a: null, player_b: null },
      checks: {
        game_ui_consistent: false,
        score_matches: false,
        possible_manipulation: false,
      },
      reason: 'GEMINI_API_KEY not configured; queued for review.',
    };
  }

  const prompt = [
    'You are ZELOS AI Referee. Analyze the match screenshot strictly and return ONLY valid JSON.',
    'Do not invent evidence, do not claim certainty when unsure, and never approve if uncertain or manipulated.',
    `Game: ${gameName}`,
    `Match Format: ${matchFormat}`,
    `Verification Instructions: ${verificationInstructions}`,
    `Player A Claimed Score: ${playerAClaim ?? 'not_submitted'}`,
    `Player B Claimed Score: ${playerBClaim ?? 'not_submitted'}`,
    'Return JSON matching exact schema:',
    '{"status":"approved|needs_review|rejected|disputed","confidence":0.0,"extracted_score":{"player_a":0,"player_b":0},"checks":{"game_ui_consistent":false,"score_matches":false,"possible_manipulation":false},"reason":"short explanation"}',
  ].join('\n');

  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    env.geminiHeliumModel
  )}:generateContent?key=${encodeURIComponent(env.geminiApiKey)}`;

  const response = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [
        {
          role: 'user',
          parts: [
            { text: prompt },
            {
              inlineData: {
                mimeType,
                data: imageBuffer.toString('base64'),
              },
            },
          ],
        },
      ],
      generationConfig: {
        temperature: 0.1,
        responseMimeType: 'application/json',
      },
    }),
  });

  if (!response.ok) {
    const errText = await response.text();
    throw new Error(`Gemini Helium request failed (${response.status}): ${errText.slice(0, 200)}`);
  }

  const data = await response.json();
  const candidateText =
    data?.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('') || '';

  return parseGeminiRefereeResponse(candidateText);
}
