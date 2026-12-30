import jwt from 'jsonwebtoken';
import { env } from '../config/env.js';
import { query } from '../config/db.js';

export function signAuthToken(user) {
  return jwt.sign(
    {
      sub: user.id,
      role: user.role,
      username: user.username,
    },
    env.jwtSecret,
    { expiresIn: env.jwtExpiresIn }
  );
}

export async function requireAuth(req, res, next) {
  try {
    const authHeader = req.headers.authorization || '';
    const bearerToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : null;
    const token = bearerToken || req.cookies?.zelos_token || null;

    if (!token) {
      return res.status(401).json({ error: 'Authentication required.' });
    }

    let payload;
    try {
      payload = jwt.verify(token, env.jwtSecret);
    } catch (error) {
      console.warn('ZELOS auth token rejected:', error.name || 'INVALID_TOKEN');
      return res.status(401).json({ error: 'Your sign-in has expired. Please sign in again.' });
    }

    let result;
    try {
      result = await query(
        `SELECT id, username, display_name, email, role, unique_player_id, email_verified,
                free_host_slots_used, penalty_level, suspended_until, onboarding_completed, gender, avatar_url
         FROM users WHERE id = $1`,
        [payload.sub]
      );
    } catch (error) {
      // A database outage is not an invalid password/token. Keep the user's
      // session intact and return a retryable service error instead of 401.
      console.error('ZELOS auth user lookup failed:', error.code || error.message || 'DATABASE_ERROR');
      return res.status(503).json({
        error: 'Account services are temporarily unavailable. Your sign-in has not been cleared; please retry.',
        code: 'AUTH_SERVICE_UNAVAILABLE'
      });
    }

    const user = result.rows[0];
    if (!user) {
      return res.status(401).json({ error: 'Account not found.' });
    }

    if (!user.email_verified) {
      return res.status(403).json({ error: 'Email verification is required.', code: 'EMAIL_NOT_VERIFIED' });
    }

    if (user.suspended_until && new Date(user.suspended_until).getTime() > Date.now()) {
      return res.status(403).json({
        error: 'Account is temporarily suspended.',
        suspended_until: user.suspended_until,
      });
    }

    req.user = user;
    return next();
  } catch (error) {
    console.error('ZELOS auth middleware failed unexpectedly:', error.code || error.message || 'AUTH_ERROR');
    return res.status(500).json({ error: 'Could not verify the account right now. Please retry.' });
  }
}

export function requireRole(...allowedRoles) {
  return (req, res, next) => {
    if (!req.user) {
      return res.status(401).json({ error: 'Authentication required.' });
    }
    if (!allowedRoles.includes(req.user.role)) {
      return res.status(403).json({ error: 'Insufficient permissions for this action.' });
    }
    return next();
  };
}
