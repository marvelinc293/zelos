import express from 'express';
import { env } from '../config/env.js';

const router = express.Router();
const windows = new Map();
const WINDOW_MS = 60_000;
const MAX_REQUESTS = 12;

function allowRequest(key) {
  const now = Date.now();
  const current = windows.get(key);
  if (!current || now - current.startedAt >= WINDOW_MS) {
    windows.set(key, { startedAt: now, count: 1 });
    if (windows.size > 5000) {
      for (const [id, value] of windows) if (now - value.startedAt >= WINDOW_MS) windows.delete(id);
    }
    return true;
  }
  if (current.count >= MAX_REQUESTS) return false;
  current.count += 1;
  return true;
}

function localHelpAnswer(message) {
  const q = message.toLowerCase().replace(/[^a-z0-9 ]/g, ' ').replace(/\\s+/g, ' ').trim();
  if (/^(hi|hello|hey|good morning|good afternoon|good evening)$/.test(q)) {
    return 'Hello! Welcome to ZELOS. I can help with tournaments, joining matches, registration, ZP and rewards. What would you like to know?';
  }
  if (/join|enter|participat|register.*tournament|tournament.*register/.test(q)) {
    return 'To join a tournament: sign in to ZELOS, open Explore tournaments, choose a competition, read its entry fee and rules, then use its Join option. After joining, open the tournament from your account and follow the match instructions when your match is scheduled. Private tournaments may require their access code.';
  }
  if (/\bzp\b|zelos points|points|reward/.test(q)) {
    return 'ZELOS Points (ZP) are the platform’s points. Your balance and point activity are shown in your ZELOS Coin/wallet area. Entry fees depend on the game and competition; little games use a 1 ZP entry fee. For a successfully completed competition, the top three receive 5 ZP, 3 ZP and 2 ZP respectively. Check each tournament’s rules before joining.';
  }
  return '';
}

async function requestModel(model, message) {
  const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': env.geminiApiKey },
    signal: AbortSignal.timeout(9_000),
    body: JSON.stringify({
      systemInstruction: {
        parts: [{ text: 'You are ZELOS AI, the helpful support assistant for the ZELOS gaming tournament platform. Answer clearly, briefly and accurately about account registration, tournaments, joining matches, results, host controls, ZP points, wallet, rewards and site navigation. Never claim a payment, registration, result, reward or account action has happened unless the user provides evidence; you cannot perform account or financial actions. Do not ask for passwords, OTPs, API keys or payment card details. Explain that Paystack purchases may require payment setup and that users should contact ZELOS support for account-specific payment issues. If you do not know a ZELOS policy, say so instead of inventing one. Keep answers friendly and practical.' }]
      },
      contents: [{ role: 'user', parts: [{ text: message }] }],
      generationConfig: { maxOutputTokens: 450, thinkingConfig: { thinkingLevel: 'LOW' } }
    })
  });
  const data = await response.json().catch(() => ({}));
  return { response, data };
}

router.post('/chat', async (req, res) => {
  const message = String(req.body?.message || '').trim();
  if (!message || message.length > 1200) {
    return res.status(400).json({ error: 'Please enter a question of up to 1,200 characters.' });
  }
  const clientKey = String(req.ip || req.socket?.remoteAddress || 'unknown').slice(0, 120);
  if (!allowRequest(clientKey)) {
    return res.status(429).json({ error: 'Please wait a moment before asking another question.' });
  }
  if (!env.geminiApiKey) {
    const localReply = localHelpAnswer(message);
    return localReply ? res.json({ reply: localReply, source: 'help-center' }) : res.status(503).json({ error: 'ZELOS AI is temporarily unavailable. Please try again later.' });
  }

  const preferredModel = String(env.geminiHeliumModel || 'gemini-3.8-flash').replace(/[^A-Za-z0-9._-]/g, '');
  const models = [...new Set([preferredModel, 'gemini-3.5-flash-lite'])];

  for (const model of models) {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const { response, data } = await requestModel(model, message);
        if (response.ok) {
          const reply = (data?.candidates?.[0]?.content?.parts || []).map(part => part.text || '').join('\\n').trim();
          if (reply) return res.json({ reply });
          console.error('ZELOS AI provider returned an empty response:', model);
          break;
        }
        const status = response.status;
        console.error('ZELOS AI provider request failed:', status, model, data?.error?.status || 'PROVIDER_ERROR');
        if ((status === 503 || status === 429) && attempt === 0) {
          await new Promise(resolve => setTimeout(resolve, 900));
          continue;
        }
        break;
      } catch (err) {
        console.error('ZELOS AI request failed:', model, err?.name || 'REQUEST_ERROR');
        if (attempt === 0) {
          await new Promise(resolve => setTimeout(resolve, 500));
          continue;
        }
        break;
      }
    }
  }

  const localReply = localHelpAnswer(message);
  if (localReply) return res.json({ reply: localReply, source: 'help-center' });
  return res.status(503).json({ error: 'ZELOS AI is temporarily busy. Please try again in a moment.' });
});

export default router;
