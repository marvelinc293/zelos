import express from 'express';
import { query, withTransaction } from '../config/db.js';
import { requireAuth, requireRole } from '../middleware/auth.js';

const router = express.Router();

router.use(requireAuth, requireRole('admin'));

router.get('/games', async (_req, res) => {
  const rows = await query('SELECT * FROM games ORDER BY id ASC');
  return res.json({ games: rows.rows });
});

router.patch('/games/:id', async (req, res) => {
  const { status, name, verification_instructions } = req.body || {};
  const sets = [];
  const params = [];

  if (status && ['active', 'disabled', 'pending_approval'].includes(status)) {
    params.push(status);
    sets.push(`status = $${params.length}`);
  }
  if (typeof name === 'string' && name.trim()) {
    params.push(name.trim());
    sets.push(`name = $${params.length}`);
  }
  if (typeof verification_instructions === 'string' && verification_instructions.trim()) {
    params.push(verification_instructions.trim());
    sets.push(`verification_instructions = $${params.length}`);
  }

  if (sets.length === 0) {
    return res.status(400).json({ error: 'No valid game fields to update.' });
  }

  params.push(req.params.id);
  const upd = await query(
    `UPDATE games SET ${sets.join(', ')}, updated_at = NOW() WHERE id = $${params.length} RETURNING *`,
    params
  );
  if (upd.rows.length === 0) {
    return res.status(404).json({ error: 'Game not found.' });
  }
  return res.json({ game: upd.rows[0] });
});

router.get('/users', async (_req, res) => {
  const rows = await query(
    `SELECT id, username, display_name, email, role, unique_player_id, email_verified,
            free_host_slots_used, penalty_level, suspended_until, created_at
     FROM users ORDER BY created_at DESC LIMIT 100`
  );
  return res.json({ users: rows.rows });
});

router.patch('/users/:id', async (req, res) => {
  const { role, suspended_until, clear_penalty } = req.body || {};
  const sets = [];
  const params = [];

  if (role && ['player', 'host', 'admin'].includes(role)) {
    params.push(role);
    sets.push(`role = $${params.length}`);
  }
  if (suspended_until !== undefined) {
    params.push(suspended_until);
    sets.push(`suspended_until = $${params.length}`);
  }
  if (clear_penalty === true) {
    sets.push('penalty_level = 0, suspended_until = NULL');
  }

  if (sets.length === 0) {
    return res.status(400).json({ error: 'No valid user update fields supplied.' });
  }

  params.push(req.params.id);
  const upd = await query(
    `UPDATE users SET ${sets.join(', ')}, updated_at = NOW()
     WHERE id = $${params.length}
     RETURNING id, username, role, penalty_level, suspended_until`,
    params
  );
  return res.json({ user: upd.rows[0] });
});

router.get('/config', async (_req, res) => {
  const rows = await query('SELECT key, value_json, updated_at FROM platform_config ORDER BY key ASC');
  return res.json({ config: rows.rows });
});

router.patch('/config/:key', async (req, res) => {
  const { value } = req.body || {};
  if (!value || typeof value !== 'object') {
    return res.status(400).json({ error: 'Configuration value object is required.' });
  }

  const upd = await query(
    `INSERT INTO platform_config (key, value_json, updated_by, updated_at)
     VALUES ($1, $2::jsonb, $3, NOW())
     ON CONFLICT (key) DO UPDATE SET value_json = EXCLUDED.value_json, updated_by = $3, updated_at = NOW()
     RETURNING *`,
    [req.params.key, JSON.stringify(value), req.user.id]
  );
  return res.json({ config: upd.rows[0] });
});

router.get('/escrow', async (_req, res) => {
  const rows = await query(
    `SELECT la.id, la.event_id, e.title AS event_title, la.account_type, la.balance, la.updated_at
     FROM ledger_accounts la
     LEFT JOIN events e ON e.id = la.event_id
     WHERE la.account_type IN ('prize_escrow', 'platform_revenue', 'bonus_pool')
     ORDER BY la.updated_at DESC`
  );
  return res.json({ accounts: rows.rows });
});

router.post('/withdrawals/:id/decision', async (req, res) => {
  const { decision } = req.body || {};
  if (!['approve', 'reject', 'mark_paid'].includes(decision)) {
    return res.status(400).json({ error: 'Decision must be approve, reject, or mark_paid.' });
  }

  const updated = await withTransaction(async (client) => {
    const wRes = await client.query('SELECT * FROM withdrawals WHERE id = $1 FOR UPDATE', [req.params.id]);
    const w = wRes.rows[0];
    if (!w) throw new Error('NOT_FOUND');

    let nextStatus = w.status;
    if (decision === 'approve') nextStatus = 'approved';
    if (decision === 'mark_paid') nextStatus = 'paid';
    if (decision === 'reject') {
      nextStatus = 'rejected';
      if (['approved', 'paid'].includes(w.status)) {
        await client.query(
          `UPDATE ledger_accounts SET balance = balance + $1, updated_at = NOW()
           WHERE owner_id = $2 AND account_type = 'user_wallet'`,
          [w.amount, w.user_id]
        );
      }
    }

    const resUpd = await client.query(
      `UPDATE withdrawals SET status = $1, reviewed_by = $2, updated_at = NOW()
       WHERE id = $3 RETURNING *`,
      [nextStatus, req.user.id, w.id]
    );
    return resUpd.rows[0];
  });

  return res.json({ withdrawal: updated });
});

export default router;
