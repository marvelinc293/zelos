import express from 'express';
import { OAuth2Client } from 'google-auth-library';
import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import { env } from '../config/env.js';
import { query, withTransaction } from '../config/db.js';
import { requireAuth, signAuthToken } from '../middleware/auth.js';
import { sendVerificationCode, sendPasswordResetCode } from '../lib/mailer.js';
import { singleImageUpload } from '../middleware/upload.js';

const router = express.Router();
const googleClient = new OAuth2Client(env.googleClientId);
const hashToken = (raw) => crypto.createHash('sha256').update(raw).digest('hex');
const makePlayerId = () => `ZLS-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;

router.post('/register', (req, res, next) => {
  singleImageUpload(req, res, (err) => {
    if (err) return res.status(400).json({ error: err.message });
    if (req.file) return res.status(400).json({ error: 'Choose one of the six ZELOS avatars. Personal photo uploads are not allowed.' });
    return next();
  });
}, async (req, res) => {
  try {
    const { username, display_name, email, password, gender, country, phone_number, whatsapp_number } = req.body || {};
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
        !String(country || '').trim() || !/^\+?[0-9 ()-]{7,24}$/.test(String(phone_number || '').trim()) ||
        !/^\+?[0-9 ()-]{7,24}$/.test(String(whatsapp_number || '').trim()) ||
        !['female','male','non_binary','prefer_not_to_say'].includes(cleanGender) ||
        gameIds.length === 0) {
      return res.status(400).json({ error: 'Complete your name, username, email, password, gender, and at least one favourite game. Profile image is optional.' });
    }

    const passwordHash = await bcrypt.hash(password, env.bcryptRounds);
    const verificationCode = String(crypto.randomInt(100000, 1000000));
    const tokenHash = hashToken(`${cleanEmail}:${verificationCode}`);
    const avatarUrl = '/new-ui/avatars/avatar-1.svg';

    const user = await withTransaction(async (client) => {
      const games = await client.query(
        "SELECT id FROM games WHERE id = ANY($1::int[]) AND status = 'active'",
        [gameIds]
      );
      if (games.rows.length !== gameIds.length) throw new Error('INVALID_GAMES');

      const created = await client.query(
        `INSERT INTO users (username, display_name, email, password_hash, role, unique_player_id,
           avatar_url, gender, country, phone_number, whatsapp_number, onboarding_completed)
         VALUES ($1, $2, $3, $4, 'user', $5, $6, $7, $8, $9, $10, TRUE)
         RETURNING id, username, display_name, email, role, unique_player_id, email_verified`,
        [cleanUsername, cleanDisplayName, cleanEmail, passwordHash, makePlayerId(), avatarUrl, cleanGender, String(country).trim(), String(phone_number).trim(), String(whatsapp_number).trim()]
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
        "INSERT INTO points_transactions (user_id, delta, reason) VALUES ($1, 10, 'Welcome bonus: 10 ZP')",
        [u.id]
      );
      await client.query(
        "INSERT INTO auth_tokens (user_id, token_hash, purpose, expires_at, attempts) VALUES ($1, $2, 'verify_email', NOW() + INTERVAL '15 minutes', 0)",
        [u.id, tokenHash]
      );
      return u;
    });

    try {
      await sendVerificationCode(user.email, verificationCode);
    } catch (mailError) {
      console.error('ZELOS verification email failed:', mailError?.message || 'Unknown email delivery error');
      return res.status(201).json({
        ok:true,
        message:'Your account has been created. Email verification is required before you can sign in.',
        verification_required:true,
        verification_email_pending:true,
        user:{id:user.id,username:user.username,display_name:user.display_name,email:user.email}
      });
    }

    return res.status(201).json({
      ok: true,
      message: 'Account created. Check your email and enter the six-digit verification code to activate your account.',
      verification_required: true,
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
      return res.status(403).json({ error: 'Verify your email address before signing in. Use the verification code sent to your inbox.' });
    }
    if (user.suspended_until && new Date(user.suspended_until).getTime() > Date.now()) {
      return res.status(403).json({ error: 'Account is temporarily suspended.', suspended_until: user.suspended_until });
    }
    const { password_hash: _ignored, ...safeUser } = user;
    return res.json({ user: safeUser, token: signAuthToken(safeUser) });
  } catch (err) {
    console.error('ZELOS password sign-in failed:', err.code || err.message || 'LOGIN_ERROR');
    return res.status(500).json({ error: 'Sign in is temporarily unavailable. Please try again.' });
  }
});


router.get('/google/config', (_req, res) => {
  if (!env.googleClientId) return res.json({ enabled: false });
  return res.json({ enabled: true, client_id: env.googleClientId });
});

router.post('/google', async (req, res) => {
  try {
    if (!env.googleClientId) return res.status(503).json({ error: 'Google sign-in is not configured yet.' });
    const credential = String(req.body?.credential || '');
    // Google Identity Services returns a signed ID token. The token is explicitly
    // submitted in this request and verified below; do not depend on a transient
    // browser cookie, which can be unavailable in privacy-restricted mobile browsers.
    if (!credential) return res.status(400).json({ error: 'Google did not return a sign-in credential. Please try again.' });
    const ticket = await googleClient.verifyIdToken({ idToken: credential, audience: env.googleClientId });
    const payload = ticket.getPayload();
    if (!payload?.sub || !payload.email || payload.email_verified !== true ||
        !['accounts.google.com','https://accounts.google.com'].includes(payload.iss)) {
      return res.status(401).json({ error: 'Google did not provide a verified account.' });
    }
    const account = await withTransaction(async client => {
      let found = await client.query('SELECT id, username, display_name, email, role, unique_player_id, email_verified, onboarding_completed, google_sub, country, phone_number, whatsapp_number FROM users WHERE google_sub = $1 OR lower(email) = lower($2) FOR UPDATE', [payload.sub, payload.email]);
      let user = found.rows.find(row => row.google_sub === payload.sub) || found.rows.find(row => row.email.toLowerCase() === payload.email.toLowerCase());
      if (user) {
        if (user.google_sub && user.google_sub !== payload.sub) throw new Error('GOOGLE_ACCOUNT_CONFLICT');
        await client.query('UPDATE users SET google_sub = $1, email_verified = TRUE, updated_at = NOW() WHERE id = $2', [payload.sub, user.id]);
        return user;
      }
      const base = String(payload.email.split('@')[0]).replace(/[^A-Za-z0-9_]/g, '').slice(0, 22) || 'zelosuser';
      let username = base + '_' + crypto.randomBytes(3).toString('hex');
      const passwordHash = await bcrypt.hash(crypto.randomBytes(32).toString('hex'), env.bcryptRounds);
      const created = await client.query(
        `INSERT INTO users (username, display_name, email, password_hash, role, unique_player_id, avatar_url, email_verified, google_sub, onboarding_completed)
         VALUES ($1,$2,$3,$4,'user',$5,$6,TRUE,$7,FALSE)
         RETURNING id, username, display_name, email, role, unique_player_id, email_verified, onboarding_completed, google_sub`,
        [username, String(payload.name || base).slice(0,64), payload.email.toLowerCase(), passwordHash, makePlayerId(), '/new-ui/avatars/avatar-1.svg', payload.sub]
      );
      user = created.rows[0];
      await client.query("INSERT INTO ledger_accounts (owner_id, account_type, currency, balance) VALUES ($1, 'user_wallet', 'BASE', 0)", [user.id]);
      await client.query("INSERT INTO points_transactions (user_id, delta, reason) VALUES ($1, 10, 'Welcome bonus: 10 ZP')", [user.id]);
      return user;
    });
    if (account.onboarding_completed === false) {
      const profile = await query('SELECT country, phone_number, whatsapp_number FROM users WHERE id = $1', [account.id]);
      account.contact_details_complete = Boolean(profile.rows[0]?.country && profile.rows[0]?.phone_number && profile.rows[0]?.whatsapp_number);
    }
    return res.json({ ok: true, user: account, token: signAuthToken(account), is_new_user: !account.country || !account.phone_number || !account.whatsapp_number });
  } catch (err) {
    if (err.message === 'GOOGLE_ACCOUNT_CONFLICT') return res.status(409).json({ error: 'This email is linked to a different Google account. Sign in using your original method.' });
    console.error('ZELOS Google sign-in failed:', err.message);
    return res.status(401).json({ error: 'Google sign-in failed. Please try again.' });
  }
});


// Password reset is initiated with a username; the code is sent only to the
// verified email address already stored on that account.
router.post('/forgot-password', async (req, res) => {
  const generic = { ok: true, message: 'If the account exists and has a verified email address, a password reset code will be sent.' };
  try {
    const username = String(req.body?.username || '').trim().toLowerCase();
    if (!/^[a-z0-9_]{3,32}$/.test(username)) return res.json(generic);
    const found = await query(
      `SELECT id, email, email_verified,
        (SELECT created_at FROM auth_tokens WHERE user_id = users.id AND purpose = 'reset_password' ORDER BY created_at DESC LIMIT 1) AS last_code_sent_at
       FROM users WHERE lower(username) = $1 LIMIT 1`, [username]
    );
    const user = found.rows[0];
    if (!user || !user.email_verified || !user.email) return res.json(generic);
    if (user.last_code_sent_at && Date.now() - new Date(user.last_code_sent_at).getTime() < 60000) return res.json(generic);

    const code = String(crypto.randomInt(100000, 1000000));
    await withTransaction(async client => {
      await client.query(
        "UPDATE auth_tokens SET used_at = NOW() WHERE user_id = $1 AND purpose = 'reset_password' AND used_at IS NULL",
        [user.id]
      );
      await client.query(
        "INSERT INTO auth_tokens (user_id, token_hash, purpose, expires_at, attempts) VALUES ($1, $2, 'reset_password', NOW() + INTERVAL '15 minutes', 0)",
        [user.id, hashToken(`${user.email.toLowerCase()}:${code}`)]
      );
    });
    try {
      await sendPasswordResetCode(user.email, code);
    } catch (mailError) {
      console.error('ZELOS password reset email failed:', mailError?.message || 'Unknown email delivery error');
      await query("UPDATE auth_tokens SET used_at = NOW() WHERE user_id = $1 AND purpose = 'reset_password' AND used_at IS NULL", [user.id]);
    }
    return res.json(generic);
  } catch (err) {
    console.error('ZELOS password reset request failed:', err?.message || 'Unknown error');
    return res.json(generic);
  }
});

router.post('/reset-password', async (req, res) => {
  try {
    const username = String(req.body?.username || '').trim().toLowerCase();
    const code = String(req.body?.code || '').trim();
    const newPassword = req.body?.new_password;
    if (!/^[a-z0-9_]{3,32}$/.test(username) || !/^\d{6}$/.test(code) ||
        typeof newPassword !== 'string' || newPassword.length < 8 || newPassword.length > 128) {
      return res.status(400).json({ error: 'Enter your username, the six-digit email code, and a new password of at least 8 characters.' });
    }
    const userResult = await query('SELECT id, email FROM users WHERE lower(username) = $1 AND email_verified = TRUE LIMIT 1', [username]);
    const user = userResult.rows[0];
    if (!user) return res.status(400).json({ error: 'The code is invalid or has expired. Request a new code.' });
    const tokenHash = hashToken(`${String(user.email).toLowerCase()}:${code}`);
    const passwordHash = await bcrypt.hash(newPassword, env.bcryptRounds);
    const result = await withTransaction(async client => {
      const found = await client.query(
        `SELECT id, attempts, expires_at, used_at FROM auth_tokens
         WHERE user_id = $1 AND purpose = 'reset_password' AND token_hash = $2
         ORDER BY created_at DESC LIMIT 1 FOR UPDATE`,
        [user.id, tokenHash]
      );
      const token = found.rows[0];
      if (!token || token.used_at || new Date(token.expires_at).getTime() <= Date.now() || token.attempts >= 5) {
        await client.query(
          `UPDATE auth_tokens SET attempts = LEAST(attempts + 1, 5)
           WHERE user_id = $1 AND purpose = 'reset_password' AND used_at IS NULL
             AND expires_at > NOW() AND attempts < 5`, [user.id]
        );
        return false;
      }
      await client.query('UPDATE users SET password_hash = $1, updated_at = NOW() WHERE id = $2', [passwordHash, user.id]);
      await client.query("UPDATE auth_tokens SET used_at = NOW() WHERE user_id = $1 AND purpose = 'reset_password' AND used_at IS NULL", [user.id]);
      return true;
    });
    if (!result) return res.status(400).json({ error: 'The code is invalid or has expired. Request a new code.' });
    return res.json({ ok: true, message: 'Your password has been updated. Sign in with your username and new password.' });
  } catch (err) {
    console.error('ZELOS password reset failed:', err?.message || 'Unknown error');
    return res.status(500).json({ error: 'Could not update your password. Please try again.' });
  }
});

router.post('/logout', requireAuth, (_req, res) =>
  res.json({ ok: true, message: 'Signed out.' })
);



router.post('/verify-email-code', async (req, res) => {
  try {
    const email = String(req.body?.email || '').trim().toLowerCase();
    const code = String(req.body?.code || '').trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !/^\d{6}$/.test(code)) {
      return res.status(400).json({ error: 'Enter the six-digit code sent to your email.' });
    }
    const verified = await withTransaction(async (client) => {
      const found = await client.query(
        `SELECT t.id, t.user_id, t.attempts, t.expires_at, t.used_at
         FROM auth_tokens t JOIN users u ON u.id = t.user_id
         WHERE u.email = $1 AND t.purpose = 'verify_email' AND t.token_hash = $2
         ORDER BY t.created_at DESC LIMIT 1 FOR UPDATE OF t`,
        [email, hashToken(`${email}:${code}`)]
      );
      const token = found.rows[0];
      if (!token) {
        await client.query(
          `UPDATE auth_tokens t SET attempts = attempts + 1
           FROM users u WHERE t.user_id = u.id AND u.email = $1
             AND t.purpose = 'verify_email' AND t.used_at IS NULL
             AND t.expires_at > NOW() AND t.attempts < 5`, [email]
        );
        return { ok: false, reason: 'invalid' };
      }
      if (token.used_at || new Date(token.expires_at).getTime() <= Date.now()) return { ok: false, reason: 'expired' };
      if (token.attempts >= 5) return { ok: false, reason: 'locked' };
      await client.query('UPDATE auth_tokens SET used_at = NOW() WHERE id = $1', [token.id]);
      await client.query('UPDATE users SET email_verified = TRUE, updated_at = NOW() WHERE id = $1', [token.user_id]);
      const account = await client.query(
        `SELECT id, username, display_name, email, role, unique_player_id, email_verified,
                free_host_slots_used, suspended_until, onboarding_completed, gender, avatar_url
         FROM users WHERE id = $1`, [token.user_id]
      );
      return { ok: true, user: account.rows[0] };
    });
    if (!verified.ok) {
      const message = verified.reason === 'expired' ? 'That code has expired. Request a new code.' :
        verified.reason === 'locked' ? 'Too many incorrect attempts. Request a new code.' :
        'The verification code is incorrect.';
      return res.status(400).json({ error: message });
    }
    return res.json({ ok: true, message: 'Email verified. You are signed in.', user: verified.user, token: signAuthToken(verified.user) });
  } catch {
    return res.status(500).json({ error: 'Email verification failed. Please try again.' });
  }
});

router.post('/resend-verification-code', async (req, res) => {
  try {
    const email = String(req.body?.email || '').trim().toLowerCase();
    if (!email) return res.status(400).json({ error: 'Email is required.' });
    const found = await query(
      `SELECT id, email, email_verified,
        (SELECT created_at FROM auth_tokens WHERE user_id = users.id AND purpose = 'verify_email' ORDER BY created_at DESC LIMIT 1) AS last_code_sent_at
       FROM users WHERE email = $1`, [email]
    );
    const user = found.rows[0];
    if (!user || user.email_verified) return res.json({ ok: true, message: 'If verification is needed, a new code will be sent.' });
    if (user.last_code_sent_at && Date.now() - new Date(user.last_code_sent_at).getTime() < 60000) {
      return res.status(429).json({ error: 'Please wait one minute before requesting another code.' });
    }
    const code = String(crypto.randomInt(100000, 1000000));
    await withTransaction(async (client) => {
      await client.query(`UPDATE auth_tokens SET used_at = NOW() WHERE user_id = $1 AND purpose = 'verify_email' AND used_at IS NULL`, [user.id]);
      await client.query(
        `INSERT INTO auth_tokens (user_id, token_hash, purpose, expires_at, attempts)
         VALUES ($1, $2, 'verify_email', NOW() + INTERVAL '15 minutes', 0)`,
        [user.id, hashToken(`${email}:${code}`)]
      );
    });
    await sendVerificationCode(user.email, code);
    return res.json({ ok: true, message: 'A new verification code has been sent.' });
  } catch {
    return res.status(503).json({ error: 'Could not send a new code. Please try again.' });
  }
});

router.get('/me', requireAuth, async (req, res) => res.json({ user: req.user }));

export default router;
