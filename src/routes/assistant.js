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
    return res.status(503).json({ error: 'ZELOS AI is temporarily unavailable. Please try again later.' });
  }

  try {
    const model = String(env.geminiHeliumModel || 'gemini-2.5-flash').replace(/[^A-Za-z0-9._-]/g, '');
    const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': env.geminiApiKey },
      signal: AbortSignal.timeout(18_000),
      body: JSON.stringify({
        systemInstruction: {
          parts: [{ text: 'You are ZELOS AI, the helpful support assistant for the ZELOS gaming tournament platform. Answer clearly, briefly and accurately about account registration, tournaments, joining matches, results, host controls, ZP points, wallet, rewards and site navigation. Never claim a payment, registration, result, reward or account action has happened unless the user provides evidence; you cannot perform account or financial actions. Do not ask for passwords, OTPs, API keys or payment card details. Explain that Paystack purchases may require payment setup and that users should contact ZELOS support for account-specific payment issues. If you do not know a ZELOS policy, say so instead of inventing one. Keep answers friendly and practical.' }]
        },
        contents: [{ role: 'user', parts: [{ text: message }] }],
        generationConfig: { maxOutputTokens: 450, thinkingConfig: { thinkingLevel: 'LOW' } }
      })
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      console.error('ZELOS AI provider request failed:', response.status, data?.error?.status || 'PROVIDER_ERROR');
      return res.status(502).json({ error: 'ZELOS AI could not answer just now. Please try again shortly.' });
    }
    const reply = (data?.candidates?.[0]?.content?.parts || []).map(part => part.text || '').join('\n').trim();
    if (!reply) return res.status(502).json({ error: 'ZELOS AI returned an empty answer. Please try again.' });
    return res.json({ reply });
  } catch (err) {
    console.error('ZELOS AI request failed:', err?.name || 'REQUEST_ERROR');
    return res.status(502).json({ error: 'ZELOS AI is taking too long. Please try again.' });
  }
});

export default router;
