import express from 'express';
import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import { env } from '../config/env.js';
import { query, withTransaction } from '../config/db.js';
import { requireAuth, signAuthToken } from '../middleware/auth.js';

const router = express.Router();

function makePlayerId() {
  return `ZLS-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
}

function hashToken(raw) {
  return crypto.createHash('sha256').update(raw).digest('hex');
}

router.post('/register', async (req, res) => {
  try {
    const { username, display_name, email, password, role } = req.body || {};
    const cleanUsername = String(username || '').trim().toLowerCase();
    const cleanEmail = String(email || '').trim().toLowerCase();
    const cleanDisplayName = String(display_name || username || '').trim();
    const chosenRole = role === 'host' ? 'host' : 'player';

    if (!cleanUsername || !cleanEmail || !password || String(password).length < 8) {
      return res.status(400).json({
        error: 'Username, valid email, and a password of at least 8 characters are required.',
      });
    }

    const exists = await query(
      'SELECT id FROM users WHERE username = $1 OR email = $2',
      [cleanUsername, cleanEmail]
    );
    if (exists.rows.length > 0) {
      return res.status(409).json({ error: 'Username or email is already registered.' });
    }

    const passwordHash = await bcrypt.hash(String(password), env.bcryptRounds);
    const rawVerifyToken = crypto.randomBytes(24).toString('hex');
    const tokenHash = hashToken(rawVerifyToken);

    const user = await withTransaction(async (client) => {
      const created = await client.query(
        `INSERT INTO users (username, display_name, email, password_hash, role, unique_player_id)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING id, username, display_name, email, role, unique_player_id, email_verified, free_host_slots_used`,
        [cleanUsername, cleanDisplayName, cleanEmail, passwordHash, chosenRole, makePlayerId()]
      );
      const u = created.rows[0];

      await client.query(
        `INSERT INTO ledger_accounts (owner_id, account_type, currency, balance)
         VALUES ($1, 'user_wallet', 'BASE', 0)`,
        [u.id]
      );

      await client.query(
        `INSERT INTO player_stats (user_id, game_id, wins, losses, draws, points, elo_rating)
         VALUES ($1, NULL, 0, 0, 0, 0, 1200)`,
        [u.id]
      );

      await client.query(
        `INSERT INTO auth_tokens (user_id, token_hash, purpose, expires_at)
         VALUES ($1, $2, 'verify_email', NOW() + INTERVAL '24 hours')`,
        [u.id, tokenHash]
      );

      return u;
    });

    const token = signAuthToken(user);
    return res.status(201).json({
      user,
      token,
      verification_token: env.nodeEnv === 'development' ? rawVerifyToken : undefined,
    });
  } catch (err) {
    return res.status(500).json({ error: 'Registration failed.', detail: err.message });
  }
});

router.post('/login', async (req, res) => {
  try {
    const { identifier, password } = req.body || {};
    const cleanId = String(identifier || '').trim().toLowerCase();

    if (!cleanId || !password) {
      return res.status(400).json({ error: 'Username/email and password are required.' });
    }

    const found = await query(
      `SELECT id, username, display_name, email, password_hash, role, unique_player_id,
              email_verified, free_host_slots_used, suspended_until
       FROM users WHERE username = $1 OR email = $1`,
      [cleanId]
    );
    const user = found.rows[0];
    if (!user) {
      return res.status(401).json({ error: 'Invalid credentials.' });
    }

    const ok = await bcrypt.compare(String(password), user.password_hash);
    if (!ok) {
      return res.status(401).json({ error: 'Invalid credentials.' });
    }

    if (user.suspended_until && new Date(user.suspended_until).getTime() > Date.now()) {
      return res.status(403).json({
        error: 'Account is temporarily suspended.',
        suspended_until: user.suspended_until,
      });
    }

    const { password_hash: _ignored, ...safeUser } = user;
    const token = signAuthToken(safeUser);
    return res.json({ user: safeUser, token });
  } catch (err) {
    return res.status(500).json({ error: 'Sign in failed.', detail: err.message });
  }
});

router.post('/logout', requireAuth, (_req, res) => {
  return res.json({ ok: true, message: 'Signed out.' });
});

router.post('/verify-email', async (req, res) => {
  try {
    const { token } = req.body || {};
    if (!token) {
      return res.status(400).json({ error: 'Verification token is required.' });
    }

    const tokenHash = hashToken(String(token));
    const found = await query(
      `SELECT id, user_id, expires_at, used_at
       FROM auth_tokens
       WHERE token_hash = $1 AND purpose = 'verify_email'`,
      [tokenHash]
    );
    const row = found.rows[0];
    if (!row || row.used_at || new Date(row.expires_at).getTime() < Date.now()) {
      return res.status(400).json({ error: 'Invalid or expired verification token.' });
    }

    await withTransaction(async (client) => {
      await client.query('UPDATE auth_tokens SET used_at = NOW() WHERE id = $1', [row.id]);
      await client.query('UPDATE users SET email_verified = TRUE, updated_at = NOW() WHERE id = $1', [
        row.user_id,
      ]);
    });

    return res.json({ ok: true, message: 'Email verified.' });
  } catch (err) {
    return res.status(500).json({ error: 'Email verification failed.', detail: err.message });
  }
});

router.post('/forgot-password', async (req, res) => {
  try {
    const { email } = req.body || {};
    const cleanEmail = String(email || '').trim().toLowerCase();
    if (!cleanEmail) {
      return res.status(400).json({ error: 'Email is required.' });
    }

    const found = await query('SELECT id FROM users WHERE email = $1', [cleanEmail]);
    let rawResetToken = null;

    if (found.rows[0]) {
      rawResetToken = crypto.randomBytes(24).toString('hex');
      await query(
        `INSERT INTO auth_tokens (user_id, token_hash, purpose, expires_at)
         VALUES ($1, $2, 'reset_password', NOW() + INTERVAL '1 hour')`,
        [found.rows[0].id, hashToken(rawResetToken)]
      );
    }

    return res.json({
      ok: true,
      message: 'If an account exists for that email, reset instructions have been issued.',
      reset_token: env.nodeEnv === 'development' ? rawResetToken : undefined,
    });
  } catch (err) {
    return res.status(500).json({ error: 'Password reset request failed.', detail: err.message });
  }
});

router.post('/reset-password', async (req, res) => {
  try {
    const { token, new_password } = req.body || {};
    if (!token || !new_password || String(new_password).length < 8) {
      return res.status(400).json({
        error: 'Valid token and a new password of at least 8 characters are required.',
      });
    }

    const tokenHash = hashToken(String(token));
    const found = await query(
      `SELECT id, user_id, expires_at, used_at
       FROM auth_tokens
       WHERE token_hash = $1 AND purpose = 'reset_password'`,
      [tokenHash]
    );
    const row = found.rows[0];
    if (!row || row.used_at || new Date(row.expires_at).getTime() < Date.now()) {
      return res.status(400).json({ error: 'Invalid or expired reset token.' });
    }

    const passwordHash = await bcrypt.hash(String(new_password), env.bcryptRounds);
    await withTransaction(async (client) => {
      await client.query('UPDATE auth_tokens SET used_at = NOW() WHERE id = $1', [row.id]);
      await client.query('UPDATE users SET password_hash = $1, updated_at = NOW() WHERE id = $2', [
        passwordHash,
        row.user_id,
      ]);
    });

    return res.json({ ok: true, message: 'Password updated.' });
  } catch (err) {
    return res.status(500).json({ error: 'Password reset failed.', detail: err.message });
  }
});

router.get('/me', requireAuth, async (req, res) => {
  return res.json({ user: req.user });
});

export default router;
