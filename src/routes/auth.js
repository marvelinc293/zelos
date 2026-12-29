import express from 'express';
import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import { env } from '../config/env.js';
import { query, withTransaction } from '../config/db.js';
import { requireAuth, signAuthToken } from '../middleware/auth.js';
import { sendVerificationCode } from '../lib/mailer.js';
import { singleImageUpload } from '../middleware/upload.js';

const router = express.Router();
const hashToken = (raw) => crypto.createHash('sha256').update(raw).digest('hex');
const makePlayerId = () => `ZLS-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;

router.post('/register', (req, res, next) => {
  singleImageUpload(req, res, (err) => {
    if (err) return res.status(400).json({ error: err.message });
    return next();
  });
}, async (req, res) => {
  try {
    const { username, display_name, email, password, gender } = req.body || {};
    const cleanEmail = String(email || '').trim().toLowerCase();
    const cleanUsername = String(username || '').trim();
    const cleanDisplayName = String(display_name || '').trim();
    const cleanGender = String(gender || '').trim().toLowerCase();
    let gameIds = [];
    try {
      const rawGames = req.body?.favorite_game_ids || '[]';
      const parsed = Array.isArray(rawGames) ? rawGames : JSON.parse(rawGames);
      if (!Array.isArray(parsed)) throw new Error('INVALID_GAME_LIST');
      gameIds = [...new Set(parsed.map((id) => Number.parseInt(id, 10)).filter(Number.isInteger))].slice(0, 20);
    } catch {
      return res.status(400).json({ error: 'Choose at least one valid favourite game.' });
    }

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail) ||
        typeof password !== 'string' || password.length < 8 ||
        !/^[A-Za-z0-9_]{3,32}$/.test(cleanUsername) ||
        !cleanDisplayName || cleanDisplayName.length > 64 ||
        !['female','male','non_binary','prefer_not_to_say'].includes(cleanGender) ||
        gameIds.length === 0) {
      return res.status(400).json({ error: 'Complete your name, username, email, password, gender, and at least one favourite game. Profile image is optional.' });
    }

    const passwordHash = await bcrypt.hash(password, env.bcryptRounds);
    const verificationCode = String(crypto.randomInt(100000, 1000000));
    const tokenHash = hashToken(`${cleanEmail}:${verificationCode}`);
    const avatarUrl = req.file
      ? `data:${req.file.mimetype};base64,${req.file.buffer.toString('base64')}`
      : null;

    const user = await withTransaction(async (client) => {
      const games = await client.query(
        "SELECT id FROM games WHERE id = ANY($1::int[]) AND status = 'active'",
        [gameIds]
      );
      if (games.rows.length !== gameIds.length) throw new Error('INVALID_GAMES');

      const created = await client.query(
        `INSERT INTO users (username, display_name, email, password_hash, role, unique_player_id,
           avatar_url, gender, onboarding_completed)
         VALUES ($1, $2, $3, $4, 'user', $5, $6, $7, TRUE)
         RETURNING id, username, display_name, email, role, unique_player_id, email_verified`,
        [cleanUsername, cleanDisplayName, cleanEmail, passwordHash, makePlayerId(), avatarUrl, cleanGender]
      );
      const u = created.rows[0];
      await client.query(
        "INSERT INTO ledger_accounts (owner_id, account_type, currency, balance) VALUES ($1, 'user_wallet', 'BASE', 0)",
        [u.id]
      );
      for (const gameId of gameIds) {
        await client.query('INSERT INTO user_favorite_games (user_id, game_id) VALUES ($1, $2)', [u.id, gameId]);
        await client.query(
          `INSERT INTO player_stats (user_id, game_id, wins, losses, draws, points, elo_rating)
           VALUES ($1, $2, 0, 0, 0, 0, 1200) ON CONFLICT DO NOTHING`,
          [u.id, gameId]
        );
      }
      await client.query(
        "INSERT INTO points_transactions (user_id, delta, reason) VALUES ($1, 4, 'Welcome bonus: four free tournament hosting credits')",
        [u.id]
      );
      await client.query(
        "INSERT INTO auth_tokens (user_id, token_hash, purpose, expires_at) VALUES ($1, $2, 'verify_email', NOW() + INTERVAL '15 minutes', 0)",
        [u.id, tokenHash]
      );
      return u;
    });

    try {
      await sendVerificationCode(user.email, verificationCode);
    } catch (mailError) {
      console.error('ZELOS verification email failed:', mailError?.message || 'Unknown email delivery error');
      return res.status(503).json({
        error: 'Your account was created, but the verification code could not be sent. Please try again later or contact support.',
        code: 'VERIFICATION_EMAIL_FAILED'
      });
    }

    return res.status(201).json({
      ok: true,
      message: 'Account created. Enter the six-digit verification code sent to your email. It expires in 15 minutes.',
      user: { id: user.id, username: user.username, display_name: user.display_name, email: user.email }
    });
  } catch (err) {
    if (err.code === '23505') return res.status(409).json({ error: 'Username or email is already registered.' });
    if (err.message === 'INVALID_GAMES') return res.status(400).json({ error: 'One or more selected games are unavailable.' });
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
       FROM users WHERE lower(username) = $1 OR email = $1`, [cleanId]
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


router.post('/verify-email-code', async (req, res) => {
  try {
    const email = String(req.body?.email || '').trim().toLowerCase();
    const code = String(req.body?.code || '').trim();
    if (!/^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/.test(email) || !/^\\d{6}$/.test(code)) {
      return res.status(400).json({ error: 'Enter the six-digit code sent to your email.' });
    }
    const verified = await withTransaction(async (client) => {
      const found = await client.query(
        `SELECT t.id, t.user_id, t.attempts, t.expires_at, t.used_at
         FROM auth_tokens t JOIN users u ON u.id = t.user_id
         WHERE u.email = $1 AND t.purpose = 'verify_email'
           AND t.token_hash = $2
         ORDER BY t.created_at DESC LIMIT 1 FOR UPDATE OF t`,
        [email, hashToken(`${email}:${code}`)]
      );
      const token = found.rows[0];
      if (!token) {
        await client.query(
          `UPDATE auth_tokens t SET attempts = attempts + 1
           FROM users u WHERE t.user_id = u.id AND u.email = $1
             AND t.purpose = 'verify_email' AND t.used_at IS NULL
             AND t.expires_at > NOW() AND t.attempts < 5`,
          [email]
        );
        return { ok: false, reason: 'invalid' };
      }
      if (token.used_at || new Date(token.expires_at).getTime() <= Date.now()) return { ok: false, reason: 'expired' };
      if (token.attempts >= 5) return { ok: false, reason: 'locked' };
      await client.query('UPDATE auth_tokens SET used_at = NOW() WHERE id = $1', [token.id]);
      await client.query('UPDATE users SET email_verified = TRUE, updated_at = NOW() WHERE id = $1', [token.user_id]);
      return { ok: true };
    });
    if (!verified.ok) {
      const message = verified.reason === 'expired' ? 'That code has expired. Please contact support to request a new one.' :
        verified.reason === 'locked' ? 'Too many incorrect attempts. Please contact support.' :
        'The verification code is incorrect.';
      return res.status(400).json({ error: message });
    }
    return res.json({ ok: true, message: 'Email verified. You can now sign in.' });
  } catch {
    return res.status(500).json({ error: 'Email verification failed. Please try again.' });
  }
});

router.post('/resend-verification-code', async (req, res) => {
  try {
    const email = String(req.body?.email || '').trim().toLowerCase();
    if (!email) return res.status(400).json({ error: 'Email is required.' });
    const found = await query('SELECT id, email, email_verified FROM users WHERE email = $1', [email]);
    const user = found.rows[0];
    if (!user || user.email_verified) return res.json({ ok: true, message: 'If the account needs verification, a new code will be sent.' });
    const code = String(crypto.randomInt(100000, 1000000));
    await withTransaction(async (client) => {
      await client.query(
        `UPDATE auth_tokens SET used_at = NOW()
         WHERE user_id = $1 AND purpose = 'verify_email' AND used_at IS NULL`,
        [user.id]
      );
      await client.query(
        `INSERT INTO auth_tokens (user_id, token_hash, purpose, expires_at, attempts)
         VALUES ($1, $2, 'verify_email', NOW() + INTERVAL '15 minutes', 0)`,
        [user.id, hashToken(`${email}:${code}`)]
      );
    });
    await sendVerificationCode(user.email, code);
    return res.json({ ok: true, message: 'A new verification code has been sent.' });
  } catch (err) {
    console.error('ZELOS verification code resend failed:', err?.message || 'Unknown email delivery error');
    return res.status(503).json({ error: 'Could not send a verification code. Please try again shortly.' });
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
    return res.json({ ok: true, message: 'Verification email sent. Check your inbox and spam folder.' });
  } catch (mailError) {
    console.error('ZELOS verification resend failed:', mailError?.message || 'Unknown email delivery error');
    return res.status(503).json({ error: 'Could not send the verification email. Please try again shortly.' });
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
      const resetUrl = env.appUrl.replace(/\/+$/, '') + '/?reset_password=' + encodeURIComponent(rawResetToken);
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
