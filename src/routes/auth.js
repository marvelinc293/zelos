import express from 'express';
import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import { env } from '../config/env.js';
import { query, withTransaction } from '../config/db.js';
import { requireAuth, signAuthToken } from '../middleware/auth.js';
import { sendVerificationEmail, sendPasswordResetEmail } from '../lib/mailer.js';

const router = express.Router();
const hashToken = (raw) => crypto.createHash('sha256').update(raw).digest('hex');
const makePlayerId = () => `ZLS-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
const verificationUrl = (token) =>
  `${env.appUrl.replace(/\/+$/, '')}/api/auth/verify-email?token=${encodeURIComponent(token)}`;

router.post('/register', async (req, res) => {
  try {
    const { username, display_name, email, password } = req.body || {};
    const cleanEmail = String(email || '').trim().toLowerCase();
    const cleanUsername = String(username || `new_user_${crypto.randomBytes(5).toString('hex')}`).trim().toLowerCase();
    const cleanDisplayName = String(display_name || 'New ZELOS User').trim();

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail) ||
        typeof password !== 'string' || password.length < 8) {
      return res.status(400).json({ error: 'Enter a valid Gmail or email address and a password of at least 8 characters.' });
    }

    const passwordHash = await bcrypt.hash(password, env.bcryptRounds);
    const rawToken = crypto.randomBytes(32).toString('hex');
    const tokenHash = hashToken(rawToken);
    const user = await withTransaction(async (client) => {
      const created = await client.query(
        `INSERT INTO users (username, display_name, email, password_hash, role, unique_player_id)
         VALUES ($1, $2, $3, $4, 'user', $5)
         RETURNING id, username, display_name, email, role, unique_player_id, email_verified, free_host_slots_used`,
        [cleanUsername, cleanDisplayName, cleanEmail, passwordHash, makePlayerId()]
      );
      const u = created.rows[0];
      await client.query(
        `INSERT INTO ledger_accounts (owner_id, account_type, currency, balance)
         VALUES ($1, 'user_wallet', 'BASE', 0)`, [u.id]
      );
      await client.query(
        `INSERT INTO player_stats (user_id, game_id, wins, losses, draws, points, elo_rating)
         VALUES ($1, NULL, 0, 0, 0, 0, 1200)`, [u.id]
      );
      await client.query(
        `INSERT INTO auth_tokens (user_id, token_hash, purpose, expires_at)
         VALUES ($1, $2, 'verify_email', NOW() + INTERVAL '24 hours')`, [u.id, tokenHash]
      );
      return u;
    });

    try {
      await sendVerificationEmail(user.email, verificationUrl(rawToken));
    } catch (mailError) {
      return res.status(503).json({
        error: 'Your account was created, but the verification email could not be sent. Configure email delivery or request another verification email.',
        code: 'VERIFICATION_EMAIL_FAILED'
      });
    }

    return res.status(201).json({
      ok: true,
      message: 'Verification email sent successfully. Check your inbox and spam folder, then verify your email before signing in.',
      user: { id: user.id, username: user.username, display_name: user.display_name, email: user.email }
    });
  } catch (err) {
    if (err.code === '23505') return res.status(409).json({ error: 'Username or email is already registered.' });
    return res.status(500).json({ error: 'Registration failed.' });
  }
});

router.post('/login', async (req, res) => {
  try {
    const { identifier, password } = req.body || {};
    const cleanId = String(identifier || '').trim().toLowerCase();
    if (!cleanId || !password) return res.status(400).json({ error: 'Username/email and password are required.' });

    const found = await query(
      `SELECT id, username, display_name, email, password_hash, role, unique_player_id,
              email_verified, free_host_slots_used, suspended_until, onboarding_completed, gender, avatar_url
       FROM users WHERE username = $1 OR email = $1`, [cleanId]
    );
    const user = found.rows[0];
    if (!user || !(await bcrypt.compare(String(password), user.password_hash))) {
      return res.status(401).json({ error: 'Invalid credentials.' });
    }
    if (!user.email_verified) {
      return res.status(403).json({
        error: 'Please verify your email before signing in.',
        code: 'EMAIL_NOT_VERIFIED'
      });
    }
    if (user.suspended_until && new Date(user.suspended_until).getTime() > Date.now()) {
      return res.status(403).json({ error: 'Account is temporarily suspended.', suspended_until: user.suspended_until });
    }
    const { password_hash: _ignored, ...safeUser } = user;
    return res.json({ user: safeUser, token: signAuthToken(safeUser) });
  } catch {
    return res.status(500).json({ error: 'Sign in failed.' });
  }
});

router.post('/logout', requireAuth, (_req, res) =>
  res.json({ ok: true, message: 'Signed out.' })
);

async function consumeVerificationToken(rawToken) {
  const tokenHash = hashToken(String(rawToken || ''));
  return withTransaction(async (client) => {
    const consumed = await client.query(
      `UPDATE auth_tokens SET used_at = NOW()
       WHERE token_hash = $1 AND purpose = 'verify_email'
         AND used_at IS NULL AND expires_at > NOW()
       RETURNING user_id`, [tokenHash]
    );
    const userId = consumed.rows[0]?.user_id;
    if (!userId) return false;
    await client.query('UPDATE users SET email_verified = TRUE, updated_at = NOW() WHERE id = $1', [userId]);
    return true;
  });
}

router.get('/verify-email', async (req, res) => {
  try {
    const ok = await consumeVerificationToken(req.query.token);
    return res.redirect(`${env.appUrl.replace(/\/+$/, '')}/?email_verification=${ok ? 'success' : 'invalid'}`);
  } catch {
    return res.redirect(`${env.appUrl.replace(/\/+$/, '')}/?email_verification=error`);
  }
});

router.post('/verify-email', async (req, res) => {
  try {
    if (!req.body?.token) return res.status(400).json({ error: 'Verification token is required.' });
    const ok = await consumeVerificationToken(req.body.token);
    if (!ok) return res.status(400).json({ error: 'Invalid, expired, or already used verification token.' });
    return res.json({ ok: true, message: 'Email verified. You can now sign in.' });
  } catch {
    return res.status(500).json({ error: 'Email verification failed.' });
  }
});

router.post('/resend-verification', async (req, res) => {
  try {
    const email = String(req.body?.email || '').trim().toLowerCase();
    if (!email) return res.status(400).json({ error: 'Email is required.' });
    const found = await query('SELECT id, email, email_verified FROM users WHERE email = $1', [email]);
    const user = found.rows[0];
    if (!user || user.email_verified) {
      return res.json({ ok: true, message: 'If the account needs verification, a new email will be sent.' });
    }
    const recent = await query(
      `SELECT id FROM auth_tokens WHERE user_id = $1 AND purpose = 'verify_email'
       AND created_at > NOW() - INTERVAL '60 seconds' LIMIT 1`, [user.id]
    );
    if (recent.rows.length) {
      return res.status(429).json({ error: 'Please wait 60 seconds before requesting another email.' });
    }
    const rawToken = crypto.randomBytes(32).toString('hex');
    await withTransaction(async (client) => {
      await client.query(
        `UPDATE auth_tokens SET used_at = NOW()
         WHERE user_id = $1 AND purpose = 'verify_email' AND used_at IS NULL`, [user.id]
      );
      await client.query(
        `INSERT INTO auth_tokens (user_id, token_hash, purpose, expires_at)
         VALUES ($1, $2, 'verify_email', NOW() + INTERVAL '24 hours')`,
        [user.id, hashToken(rawToken)]
      );
    });
    await sendVerificationEmail(user.email, verificationUrl(rawToken));
    return res.json({ ok: true, message: 'If the account needs verification, a new email will be sent.' });
  } catch {
    return res.status(500).json({ error: 'Could not resend verification email.' });
  }
});

router.post('/forgot-password', async (req, res) => {
  try {
    const email = String(req.body?.email || '').trim().toLowerCase();
    if (!email) return res.status(400).json({ error: 'Email is required.' });
    const found = await query('SELECT id, email FROM users WHERE email = $1', [email]);
    if (found.rows[0]) {
      const rawResetToken = crypto.randomBytes(32).toString('hex');
      await withTransaction(async (client) => {
        await client.query(
          `UPDATE auth_tokens SET used_at = NOW()
           WHERE user_id = $1 AND purpose = 'reset_password' AND used_at IS NULL`,
          [found.rows[0].id]
        );
        await client.query(
          `INSERT INTO auth_tokens (user_id, token_hash, purpose, expires_at)
           VALUES ($1, $2, 'reset_password', NOW() + INTERVAL '1 hour')`,
          [found.rows[0].id, hashToken(rawResetToken)]
        );
      });
      const resetUrl = `${env.appUrl.replace(/\\/+$/, '')}/?reset_password=${encodeURIComponent(rawResetToken)}`;
      await sendPasswordResetEmail(found.rows[0].email, resetUrl);
    }
    return res.json({
      ok: true,
      message: 'If an account exists for that email, password reset instructions have been sent.'
    });
  } catch {
    return res.status(500).json({ error: 'Password reset request failed.' });
  }
});

router.post('/reset-password', async (req, res) => {
  try {
    const { token, new_password } = req.body || {};
    if (!token || typeof new_password !== 'string' || new_password.length < 8) {
      return res.status(400).json({ error: 'Valid token and a new password of at least 8 characters are required.' });
    }
    const passwordHash = await bcrypt.hash(new_password, env.bcryptRounds);
    const changed = await withTransaction(async (client) => {
      const consumed = await client.query(
        `UPDATE auth_tokens SET used_at = NOW()
         WHERE token_hash = $1 AND purpose = 'reset_password'
           AND used_at IS NULL AND expires_at > NOW()
         RETURNING user_id`, [hashToken(String(token))]
      );
      const userId = consumed.rows[0]?.user_id;
      if (!userId) return false;
      await client.query('UPDATE users SET password_hash = $1, updated_at = NOW() WHERE id = $2', [passwordHash, userId]);
      return true;
    });
    if (!changed) return res.status(400).json({ error: 'Invalid, expired, or already used reset token.' });
    return res.json({ ok: true, message: 'Password updated.' });
  } catch {
    return res.status(500).json({ error: 'Password reset failed.' });
  }
});

router.get('/me', requireAuth, async (req, res) => res.json({ user: req.user }));

export default router;
