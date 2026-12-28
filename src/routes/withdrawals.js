import express from 'express';
import { query, withTransaction } from '../config/db.js';
import { requireAuth } from '../middleware/auth.js';
import { evaluateWithdrawalPrecheck } from '../lib/withdrawalService.js';

const router = express.Router();

router.post('/', requireAuth, async (req, res) => {
  try {
    const { amount, destination } = req.body || {};
    const numericAmount = Number(amount);

    if (!Number.isFinite(numericAmount) || numericAmount <= 0 || !destination) {
      return res.status(400).json({ error: 'Positive withdrawal amount and destination details are required.' });
    }

    const result = await withTransaction(async (client) => {
      const cfgRes = await client.query(
        "SELECT value_json FROM platform_config WHERE key = 'withdrawal_policy'"
      );
      const policy = cfgRes.rows[0]?.value_json || {};
      const minWithdrawal = Number(policy.min_amount ?? 0);
      const autoApproveMax = Number(policy.auto_approve_max_amount ?? 50000);

      const walletRes = await client.query(
        `SELECT id, balance FROM ledger_accounts
         WHERE owner_id = $1 AND account_type = 'user_wallet' FOR UPDATE`,
        [req.user.id]
      );
      const wallet = walletRes.rows[0];
      const balance = Number(wallet?.balance ?? 0);

      const recentRes = await client.query(
        `SELECT COUNT(*)::int AS cnt FROM withdrawals
         WHERE user_id = $1 AND created_at > NOW() - INTERVAL '24 hours'`,
        [req.user.id]
      );

      const check = evaluateWithdrawalPrecheck({
        amount: numericAmount,
        minWithdrawalAmount: minWithdrawal,
        availableBalance: balance,
        emailVerified: req.user.email_verified,
        suspendedUntil: req.user.suspended_until,
        recentWithdrawalCount24h: recentRes.rows[0]?.cnt ?? 0,
        autoApproveMaxAmount: autoApproveMax,
      });

      if (!check.allowed) {
        throw Object.assign(new Error(check.reason), { code: 'REJECTED' });
      }

      if (check.withdrawal_status === 'approved' && wallet) {
        await client.query(
          'UPDATE ledger_accounts SET balance = balance - $1, updated_at = NOW() WHERE id = $2',
          [numericAmount, wallet.id]
        );
      }

      const ins = await client.query(
        `INSERT INTO withdrawals (
           user_id, amount, destination_meta, ai_precheck_status, ai_precheck_notes, status
         ) VALUES ($1, $2, $3::jsonb, $4, $5, $6)
         RETURNING *`,
        [
          req.user.id,
          numericAmount,
          JSON.stringify(destination),
          check.ai_precheck_status,
          check.reason,
          check.withdrawal_status,
        ]
      );

      return ins.rows[0];
    });

    return res.status(201).json({ withdrawal: result });
  } catch (err) {
    const statusCode = err.code === 'REJECTED' ? 400 : 500;
    return res.status(statusCode).json({ error: err.message });
  }
});

router.get('/me', requireAuth, async (req, res) => {
  try {
    const rows = await query(
      'SELECT * FROM withdrawals WHERE user_id = $1 ORDER BY created_at DESC',
      [req.user.id]
    );
    return res.json({ withdrawals: rows.rows });
  } catch (err) {
    return res.status(500).json({ error: 'Failed to load withdrawals.', detail: err.message });
  }
});

export default router;
