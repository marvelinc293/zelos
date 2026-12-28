import express from 'express';
import { query, withTransaction } from '../config/db.js';
import { requireAuth } from '../middleware/auth.js';
import { env } from '../config/env.js';
import { DEFAULT_FEE_SPLIT } from '../lib/rules.js';
import { planEntryFeeSettlement } from '../lib/escrowService.js';
import { paymentGateway } from '../adapters/paymentGateway.js';

const router = express.Router();

router.get('/points/history', requireAuth, async (req, res) => {
  try {
    const rows = await query(
      `SELECT pt.id, pt.event_id, e.title AS event_title, pt.delta, pt.reason, pt.created_at
       FROM points_transactions pt
       LEFT JOIN events e ON e.id = pt.event_id
       WHERE pt.user_id = $1
       ORDER BY pt.created_at DESC`,
      [req.user.id]
    );
    const totalRes = await query(
      'SELECT COALESCE(SUM(delta), 0)::int AS balance FROM points_transactions WHERE user_id = $1',
      [req.user.id]
    );
    return res.json({
      balance: totalRes.rows[0]?.balance ?? 0,
      transactions: rows.rows,
    });
  } catch (err) {
    return res.status(500).json({ error: 'Failed to load ZELOS Points history.', detail: err.message });
  }
});

router.get('/points/packages', async (_req, res) => {
  try {
    const cfg = await query("SELECT value_json FROM platform_config WHERE key = 'points_packages'");
    return res.json({ packages: cfg.rows[0]?.value_json || [] });
  } catch (err) {
    return res.status(500).json({ error: 'Failed to load points packages.', detail: err.message });
  }
});

router.post('/payments/checkout', requireAuth, async (req, res) => {
  try {
    const { purpose, amount, reference_id } = req.body || {};
    const numericAmount = Number(amount);

    if (!purpose || !Number.isFinite(numericAmount) || numericAmount <= 0) {
      return res.status(400).json({ error: 'Valid payment purpose and positive amount are required.' });
    }

    const splitCfg = await query("SELECT value_json FROM platform_config WHERE key = 'fee_split'");
    const rawSplit = splitCfg.rows[0]?.value_json || {};
    const split = {
      platformPercent: Number(rawSplit.platform_percent ?? DEFAULT_FEE_SPLIT.platformPercent),
      bonusPoolPercent: Number(rawSplit.bonus_pool_percent ?? DEFAULT_FEE_SPLIT.bonusPoolPercent),
      hostPrizePercent: Number(rawSplit.host_prize_percent ?? DEFAULT_FEE_SPLIT.hostPrizePercent),
    };

    const settlement = planEntryFeeSettlement({
      entryFee: numericAmount,
      split,
      gatewayPercent: env.paymentGatewayFeePercent,
      gatewayFixedFee: env.paymentGatewayFixedFee,
    });

    const intent = await paymentGateway.createPaymentIntent({
      amount: settlement.totalPayable,
      referenceType: String(purpose),
      referenceId: reference_id || null,
      metadata: { userId: req.user.id, breakdown: settlement },
    });

    const tx = await query(
      `INSERT INTO ledger_transactions (
         amount, gateway_fee, reference_type, reference_id, gateway_tx_id, status
       ) VALUES ($1, $2, $3, $4, $5, 'pending')
       RETURNING id, amount, gateway_fee, reference_type, status, created_at`,
      [
        settlement.entryFee,
        settlement.gatewayCharge,
        String(purpose),
        reference_id || null,
        intent.intentId,
      ]
    );

    return res.status(201).json({
      transaction: tx.rows[0],
      breakdown: settlement,
      gateway_intent: intent,
    });
  } catch (err) {
    return res.status(400).json({ error: 'Checkout initialization failed.', detail: err.message });
  }
});

// Webhook endpoint expects raw body Buffer mounted in server.js
router.post('/payments/webhook', async (req, res) => {
  try {
    const sigHeader = req.headers['x-zelos-signature'] || req.headers['x-webhook-signature'] || '';
    const verified = paymentGateway.verifyWebhookSignature(req.body, String(sigHeader));
    if (!verified.valid) {
      return res.status(401).json({ error: 'Invalid webhook signature.', reason: verified.reason });
    }

    const payload = JSON.parse(Buffer.isBuffer(req.body) ? req.body.toString('utf8') : String(req.body || '{}'));
    const { gateway_tx_id, status, points_to_credit, user_id, event_id } = payload;

    if (!gateway_tx_id || status !== 'confirmed') {
      return res.status(400).json({ error: 'Webhook must specify gateway_tx_id and confirmed status.' });
    }

    await withTransaction(async (client) => {
      const txRes = await client.query(
        'SELECT * FROM ledger_transactions WHERE gateway_tx_id = $1 FOR UPDATE',
        [gateway_tx_id]
      );
      const tx = txRes.rows[0];
      if (!tx) throw new Error('TX_NOT_FOUND');
      if (tx.status === 'confirmed') return;

      await client.query(
        "UPDATE ledger_transactions SET status = 'confirmed' WHERE id = $1",
        [tx.id]
      );

      if (tx.reference_type === 'points_package' && user_id && Number(points_to_credit) > 0) {
        await client.query(
          `INSERT INTO points_transactions (user_id, event_id, delta, reason)
           VALUES ($1, $2, $3, 'Confirmed ZELOS Points package purchase')`,
          [user_id, event_id || null, Number.parseInt(points_to_credit, 10)]
        );
      }

      if (tx.reference_type === 'prize_escrow' && event_id) {
        await client.query(
          `INSERT INTO ledger_accounts (event_id, account_type, currency, balance)
           VALUES ($1, 'prize_escrow', 'BASE', $2)`,
          [event_id, tx.amount]
        );
        await client.query('UPDATE events SET escrow_funded = TRUE WHERE id = $1', [event_id]);
      }
    });

    return res.json({ ok: true });
  } catch (err) {
    if (err.message === 'TX_NOT_FOUND') {
      return res.status(404).json({ error: 'Transaction not found.' });
    }
    return res.status(400).json({ error: 'Webhook processing failed.', detail: err.message });
  }
});

export default router;
