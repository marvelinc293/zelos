// src/lib/aiReferee.js — Gemini Helium AI Referee Service for ZELOS

const GEMINI_API_BASE = 'https://generativelanguage.googleapis.com/v1beta/models';
export const DEFAULT_REFEREE_MODEL = 'gemini-helium';

const REFEREE_RESPONSE_SCHEMA = {
  type: 'OBJECT',
  properties: {
    decision: {
      type: 'STRING',
      enum: ['APPROVED', 'NEEDS_REVIEW', 'REJECTED'],
    },
    confidence: {
      type: 'NUMBER',
    },
    winner_handle: {
      type: 'STRING',
    },
    detected_players: {
      type: 'ARRAY',
      items: { type: 'STRING' },
    },
    score_summary: {
      type: 'STRING',
    },
    evidence_valid: {
      type: 'BOOLEAN',
    },
    issues: {
      type: 'ARRAY',
      items: { type: 'STRING' },
    },
    reasoning: {
      type: 'STRING',
    },
  },
  required: [
    'decision',
    'confidence',
    'winner_handle',
    'detected_players',
    'score_summary',
    'evidence_valid',
    'issues',
    'reasoning',
  ],
};

/**
 * Verifies a match result screenshot using Gemini Helium and structured JSON output.
 */
export async function verifyMatchScreenshot({
  apiKey,
  base64Image,
  mimeType = 'image/png',
  matchContext,
}) {
  if (!apiKey) {
    throw new Error('Missing Gemini API key for AI Referee.');
  }
  if (!base64Image) {
    throw new Error('Missing match screenshot image data.');
  }
  if (!matchContext?.gameName) {
    throw new Error('Missing matchContext.gameName for verification.');
  }

  const minConfidence =
    typeof matchContext.minConfidence === 'number' ? matchContext.minConfidence : 0.75;

  const prompt = [
    'You are the ZELOS AI Referee verifying competitive gaming match evidence.',
    `Game: ${matchContext.gameName}`,
    matchContext.matchFormat ? `Format: ${matchContext.matchFormat}` : null,
    matchContext.expectedPlayers?.length
      ? `Expected Players: ${matchContext.expectedPlayers.join(', ')}`
      : null,
    matchContext.verificationInstructions
      ? `Game Verification Rules: ${matchContext.verificationInstructions}`
      : null,
    'Inspect the screenshot carefully:',
    '1. Confirm whether the image shows a valid post-match scoreboard, placement, or result screen for this game.',
    '2. Flag cropped, blurry, in-progress/unfinished, edited, or mismatched game screens in `issues` and set `evidence_valid` to false if invalid.',
    '3. Extract visible player handles/IDs, final score or placement summary, and the apparent winner.',
    '4. Rate your confidence between 0 and 1. If anything is ambiguous or `evidence_valid` is false, set `decision` to "NEEDS_REVIEW" or "REJECTED" rather than guessing.',
  ]
    .filter(Boolean)
    .join('\n');

  const endpoint = `${GEMINI_API_BASE}/${DEFAULT_REFEREE_MODEL}:generateContent?key=${encodeURIComponent(apiKey)}`;

  const payload = {
    contents: [
      {
        parts: [
          { text: prompt },
          {
            inlineData: {
              mimeType,
              data: base64Image,
            },
          },
        ],
      },
    ],
    generationConfig: {
      responseMimeType: 'application/json',
      responseSchema: REFEREE_RESPONSE_SCHEMA,
      temperature: 0.1,
    },
  };

  const response = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`Gemini Helium API error (${response.status}): ${errorText}`);
  }

  const data = await response.json();
  const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text;

  if (!rawText) {
    return buildFallbackReview('Empty response received from AI Referee.');
  }

  let parsed;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return buildFallbackReview('AI Referee returned non-JSON output; queued for manual review.');
  }

  const confidence = clampConfidence(parsed.confidence);
  const evidenceValid = Boolean(parsed.evidence_valid);
  const issues = Array.isArray(parsed.issues) ? parsed.issues.map(String) : [];

  let decision = ['APPROVED', 'NEEDS_REVIEW', 'REJECTED'].includes(parsed.decision)
    ? parsed.decision
    : 'NEEDS_REVIEW';

  if (decision === 'APPROVED' && (!evidenceValid || confidence < minConfidence)) {
    decision = 'NEEDS_REVIEW';
    if (!evidenceValid) {
      issues.push('Evidence failed validation checks.');
    }
    if (confidence < minConfidence) {
      issues.push(`Confidence (${confidence.toFixed(2)}) below threshold (${minConfidence.toFixed(2)}).`);
    }
  }

  return {
    model: DEFAULT_REFEREE_MODEL,
    decision,
    confidence,
    winnerHandle: parsed.winner_handle ? String(parsed.winner_handle) : null,
    detectedPlayers: Array.isArray(parsed.detected_players)
      ? parsed.detected_players.map(String)
      : [],
    scoreSummary: parsed.score_summary ? String(parsed.score_summary) : '',
    evidenceValid,
    issues,
    reasoning: parsed.reasoning ? String(parsed.reasoning) : '',
    requiresHumanReview: decision !== 'APPROVED',
    evaluatedAt: new Date().toISOString(),
  };
}

/**
 * Builds a structured human-in-the-loop override record for database logging.
 */
export function createHumanOverrideLog({
  matchId,
  aiResult,
  overrideDecision,
  overrideWinnerHandle,
  reviewerId,
  reason,
}) {
  if (!matchId) {
    throw new Error('matchId is required to log a human override.');
  }
  if (!reviewerId) {
    throw new Error('reviewerId is required to log a human override.');
  }
  if (!reason || !String(reason).trim()) {
    throw new Error('A reason is required for human-in-the-loop overrides.');
  }

  return {
    matchId,
    aiModel: aiResult?.model || DEFAULT_REFEREE_MODEL,
    aiDecision: aiResult?.decision || 'NEEDS_REVIEW',
    aiConfidence: typeof aiResult?.confidence === 'number' ? aiResult.confidence : 0,
    aiWinnerHandle: aiResult?.winnerHandle || null,
    finalDecision: overrideDecision,
    finalWinnerHandle: overrideWinnerHandle || null,
    overriddenBy: reviewerId,
    overrideReason: String(reason).trim(),
    overriddenAt: new Date().toISOString(),
  };
}

function clampConfidence(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return 0;
  if (num < 0) return 0;
  if (num > 1) return 1;
  return num;
}

function buildFallbackReview(reason) {
  return {
    model: DEFAULT_REFEREE_MODEL,
    decision: 'NEEDS_REVIEW',
    confidence: 0,
    winnerHandle: null,
    detectedPlayers: [],
    scoreSummary: '',
    evidenceValid: false,
    issues: [reason],
    reasoning: reason,
    requiresHumanReview: true,
    evaluatedAt: new Date().toISOString(),
  };
}
