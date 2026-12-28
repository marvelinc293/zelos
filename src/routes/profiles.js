import express from 'express';
import bcrypt from 'bcryptjs';
import { env } from '../config/env.js';
import { query } from '../config/db.js';
import { requireAuth } from '../middleware/auth.js';

const router = express.Router();

// Public profile endpoint: strictly excludes email, wallet balance, and private account details
router.get('/:username', async (req, res) => {
  try {
    const cleanUsername = String(req.params.username || '').trim().toLowerCase();
    const userRes = await query(
      `SELECT id, username, display_name, role, avatar_url, unique_player_id, created_at
       FROM users WHERE username = $1`,
      [cleanUsername]
    );
    const user = userRes.rows[0];
    if (!user) {
      return res.status(404).json({ error: 'Player profile not found.' });
    }

    const statsRes = await query(
      `SELECT ps.game_id, g.name AS game_name, ps.wins, ps.losses, ps.draws, ps.points, ps.elo_rating
       FROM player_stats ps
       LEFT JOIN games g ON g.id = ps.game_id
       WHERE ps.user_id = $1`,
      [user.id]
    );

    const historyRes = await query(
      `SELECT e.id AS event_id, e.title, e.event_type, e.status, er.final_position, er.registered_at
       FROM event_registrations er
       JOIN events e ON e.id = er.event_id
       WHERE er.user_id = $1 AND e.visibility = 'public'
       ORDER BY er.registered_at DESC
       LIMIT 25`,
      [user.id]
    );

    return res.json({
      profile: user,
      rankings: statsRes.rows,
      history: historyRes.rows,
    });
  } catch (err) {
    return res.status(500).json({ error: 'Failed to load profile.', detail: err.message });
  }
});

router.patch('/me', requireAuth, async (req, res) => {
  try {
    const { display_name, avatar_url, current_password, new_password } = req.body || {};
    const updates = [];
    const params = [];

    if (typeof display_name === 'string' && display_name.trim()) {
      params.push(display_name.trim());
      updates.push(`display_name = $${params.length}`);
    }

    if (typeof avatar_url === 'string') {
      params.push(avatar_url.trim() || null);
      updates.push(`avatar_url = $${params.length}`);
    }

    if (new_password) {
      if (!current_password || String(new_password).length < 8) {
        return res.status(400).json({
          error: 'Current password and a new password of at least 8 characters are required.',
        });
      }
      const pwRow = await query('SELECT password_hash FROM users WHERE id = $1', [req.user.id]);
      const valid = await bcrypt.compare(String(current_password), pwRow.rows[0].password_hash);
      if (!valid) {
        return res.status(401).json({ error: 'Current password is incorrect.' });
      }
      const hash = await bcrypt.hash(String(new_password), env.bcryptRounds);
      params.push(hash);
      updates.push(`password_hash = $${params.length}`);
    }

    if (updates.length === 0) {
      return res.status(400).json({ error: 'No valid profile fields provided.' });
    }

    params.push(req.user.id);
    const updated = await query(
      `UPDATE users SET ${updates.join(', ')}, updated_at = NOW()
       WHERE id = $${params.length}
       RETURNING id, username, display_name, email, role, avatar_url, unique_player_id, email_verified`,
      params
    );

    return res.json({ user: updated.rows[0] });
  } catch (err) {
    return res.status(500).json({ error: 'Failed to update profile.', detail: err.message });
  }
});

router.put('/me/game-ids', requireAuth, async (req, res) => {
  try {
    const { game_id, in_game_id } = req.body || {};
    const gameIdNum = Number.parseInt(game_id, 10);
    const cleanGameId = String(in_game_id || '').trim();

    if (!Number.isInteger(gameIdNum) || !cleanGameId) {
      return res.status(400).json({ error: 'Valid game_id and in_game_id are required.' });
    }

    const gameExists = await query('SELECT id FROM games WHERE id = $1', [gameIdNum]);
    if (gameExists.rows.length === 0) {
      return res.status(404).json({ error: 'Game not found.' });
    }

    const saved = await query(
      `INSERT INTO player_game_ids (user_id, game_id, in_game_id, verified)
       VALUES ($1, $2, $3, FALSE)
       ON CONFLICT (user_id, game_id)
       DO UPDATE SET in_game_id = EXCLUDED.in_game_id, updated_at = NOW()
       RETURNING *`,
      [req.user.id, gameIdNum, cleanGameId]
    );

    return res.json({ linked_game_id: saved.rows[0] });
  } catch (err) {
    return res.status(500).json({ error: 'Failed to save linked game ID.', detail: err.message });
  }
});

router.get('/me/wallet', requireAuth, async (req, res) => {
  try {
    const walletRes = await query(
      `SELECT id, currency, balance
       FROM ledger_accounts
       WHERE owner_id = $1 AND account_type = 'user_wallet'`,
      [req.user.id]
    );

    const pointsRes = await query(
      `SELECT COALESCE(SUM(delta), 0)::int AS zelos_points
       FROM points_transactions WHERE user_id = $1`,
      [req.user.id]
    );

    return res.json({
      wallet: walletRes.rows[0] || { currency: 'BASE', balance: '0.00' },
      zelos_points: pointsRes.rows[0]?.zelos_points ?? 0,
    });
  } catch (err) {
    return res.status(500).json({ error: 'Failed to fetch wallet.', detail: err.message });
  }
});

router.get('/me/notifications', requireAuth, async (req, res) => {
  try {
    const rows = await query(
      `SELECT id, type, title, message, read_at, created_at
       FROM notifications WHERE user_id = $1 ORDER BY created_at DESC LIMIT 50`,
      [req.user.id]
    );
    return res.json({ notifications: rows.rows });
  } catch (err) {
    return res.status(500).json({ error: 'Failed to fetch notifications.', detail: err.message });
  }
});

export default router;
