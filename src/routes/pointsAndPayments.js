import express from 'express';
import crypto from 'crypto';
import { query, withTransaction } from '../config/db.js';
import { requireAuth } from '../middleware/auth.js';
import { paymentGateway } from '../adapters/paymentGateway.js';
import { createNotification, deliverPush } from '../lib/notifications.js';
import { settleEventEntryPayment } from './events.js';

const router = express.Router();
const ZP_PRICE_NGN = 55;
const ZP_PACKAGE_STEP = 20;

function packages() {
  return [20, 40, 100, 200, 500].map(points => ({
    points,
    amount_ngn: points * ZP_PRICE_NGN,
    rate: '₦55 per ZP',
  }));
}

async function settleFlutterwavePayment(reference, verified) {
  if (!verified || verified.status !== 'successful' || verified.currency !== 'NGN' || verified.tx_ref !== reference) {
    throw new Error('PAYMENT_NOT_SUCCESSFUL');
  }
  const pendingType=await query('SELECT reference_type FROM ledger_transactions WHERE gateway_tx_id=$1',[reference]);
  if(pendingType.rows[0]?.reference_type==='event_entry') return settleEventEntryPayment(reference,verified);
  return withTransaction(async client => {
    const found = await client.query(
      'SELECT * FROM ledger_transactions WHERE gateway_tx_id = $1 FOR UPDATE',
      [reference]
    );
    const tx = found.rows[0];
    if (!tx) throw new Error('TX_NOT_FOUND');
    if (tx.status === 'confirmed') return { alreadyProcessed: true, points: Number(tx.metadata?.points_to_credit || 0) };
    // Flutterwave reports the product amount and the actual amount charged separately.
    // The fee must have been passed to the customer and ZELOS must receive the full base price.
    const baseAmount = Number(tx.amount);
    const chargedAmount = Number(verified.charged_amount);
    const expectedTotal = Number(tx.metadata?.expected_total_ngn);
    if (!Number.isSafeInteger(chargedAmount) || !Number.isSafeInteger(expectedTotal) ||
        Number(verified.amount) !== baseAmount || chargedAmount !== expectedTotal || chargedAmount < baseAmount) {
      throw new Error('PAYMENT_FEE_NOT_PASSED');
    }
    const providerFee = chargedAmount - baseAmount;
    if (tx.reference_type !== 'points_package') throw new Error('UNSUPPORTED_PAYMENT_PURPOSE');
    const points = Number(tx.metadata?.points_to_credit);
    if (!Number.isInteger(points) || points < 1 || points > 5000) {
      throw new Error('INVALID_POINTS_PACKAGE');
    }
    await client.query(
      "UPDATE ledger_transactions SET status = 'confirmed', gateway_fee = $2, metadata = COALESCE(metadata, '{}'::jsonb) || $3::jsonb WHERE id = $1",
      [tx.id, providerFee, JSON.stringify({ customer_total_ngn: chargedAmount, flutterwave_fee_ngn: providerFee })]
    );
    await client.query(
      'INSERT INTO points_transactions (user_id, delta, reason) VALUES ($1, $2, $3)',
      [tx.reference_id, points, 'Flutterwave purchase: ' + points + ' ZP']
    );
    const notificationTitle = 'ZP payment confirmed';
    const notificationBody = 'Your payment of ₦' + baseAmount.toLocaleString('en-NG') +
      ' has been confirmed. ' + points + ' ZP has been added to your wallet.';
    await createNotification(client, tx.reference_id, {
      type: 'payment_confirmed',
      title: notificationTitle,
      body: notificationBody,
      data: { payment_reference: reference, points_credited: points, amount_ngn: baseAmount },
      dedupeKey: 'payment-confirmed:' + reference,
    });
    return {
      alreadyProcessed: false,
      points,
      userId: tx.reference_id,
      push: { title: notificationTitle, body: notificationBody, url: '/?notifications', tag: 'payment-confirmed-' + reference },
    };
  });
}

router.get('/points/history', requireAuth, async (req, res) => {
  try {
    const rows = await query(
      'SELECT pt.id, pt.event_id, e.title AS event_title, pt.delta, pt.reason, pt.created_at ' +
      'FROM points_transactions pt LEFT JOIN events e ON e.id = pt.event_id ' +
      'WHERE pt.user_id = $1 ORDER BY pt.created_at DESC',
      [req.user.id]
    );
    const totalRes = await query(
      'SELECT COALESCE(SUM(delta), 0)::int AS balance FROM points_transactions WHERE user_id = $1',
      [req.user.id]
    );
    return res.json({ balance: totalRes.rows[0]?.balance ?? 0, transactions: rows.rows });
  } catch (err) {
    return res.status(500).json({ error: 'Failed to load ZELOS Points history.' });
  }
});

router.get('/points/packages', (_req, res) => res.json({
  currency: 'NGN',
  zp_rate_ngn: ZP_PRICE_NGN,
  packages: packages(),
  payment_methods: ['card'],
  live_checkout_enabled: paymentGateway.isConfigured(),
}));

router.post('/payments/quote', requireAuth, async (req, res) => {
  try {
    const points = Number(req.body?.points);
    if (!Number.isInteger(points) || points < 1 || points > 5000) {
      return res.status(400).json({ error: 'Choose a whole-number amount from 1 to 5,000 ZP.' });
    }
    if (!paymentGateway.isConfigured()) {
      return res.status(503).json({ error: 'Flutterwave test credentials are not configured yet.' });
    }
    const baseAmount = points * ZP_PRICE_NGN;
    const quote = await paymentGateway.quoteTransactionFee(baseAmount, 'NGN');
    return res.json({ provider: 'flutterwave', points, amount_ngn: baseAmount, processing_fee_ngn: quote.fee, total_ngn: quote.total, currency: 'NGN' });
  } catch (err) {
    return res.status(400).json({ error: err.message || 'Could not calculate the processing fee.' });
  }
});

router.post('/payments/checkout', requireAuth, async (req, res) => {
  try {
    const points = Number(req.body?.points);
    if (!Number.isInteger(points) || points < 1 || points > 5000) {
      return res.status(400).json({ error: 'Choose a whole-number amount from 1 to 5,000 ZP.' });
    }
    if (!paymentGateway.isConfigured()) {
      return res.status(503).json({ error: 'Flutterwave test credentials must be configured securely before checkout can be tested.' });
    }
    const account = await query('SELECT email FROM users WHERE id = $1', [req.user.id]);
    if (!account.rows[0]?.email) return res.status(400).json({ error: 'A valid account email is required for checkout.' });

    const amount = points * ZP_PRICE_NGN;
    const feeQuote = await paymentGateway.quoteTransactionFee(amount, 'NGN');
    const reference = 'zelos_' + crypto.randomUUID().replaceAll('-', '');
    const pending = await query(
      "INSERT INTO ledger_transactions (amount, gateway_fee, reference_type, reference_id, gateway_tx_id, status, metadata) " +
      "VALUES ($1, 0, 'points_package', $2, $3, 'pending', $4::jsonb) RETURNING id, amount, status, created_at",
      [amount, req.user.id, reference, JSON.stringify({ points_to_credit: points, currency: 'NGN', expected_total_ngn: feeQuote.total, quoted_fee_ngn: feeQuote.fee })]
    );
    try {
      const appUrl = process.env.APP_URL || process.env.APP_ORIGIN || 'https://zelos-platform-rebuild.onrender.com';
      const intent = await paymentGateway.createPaymentIntent({
        amount,
        currency: 'NGN',
        email: account.rows[0].email,
        callbackUrl: appUrl + '/?payment_reference=' + encodeURIComponent(reference),
        reference,
        metadata: { transaction_id: pending.rows[0].id, user_id: req.user.id, purpose: 'points_package', points_to_credit: points, expected_total_ngn: feeQuote.total },
      });
      return res.status(201).json({
        transaction: pending.rows[0],
        points,
        amount_ngn: amount,
        gateway_intent: intent,
      });
    } catch (error) {
      await query("UPDATE ledger_transactions SET status = 'failed' WHERE id = $1", [pending.rows[0].id]);
      throw error;
    }
  } catch (err) {
    return res.status(err.message.includes('not enabled') ? 503 : 400).json({ error: err.message || 'Checkout initialization failed.' });
  }
});

router.get('/payments/verify', async (req, res) => {
  try {
    const reference = String(req.query.reference || req.query.trxref || '').trim();
    if (!/^zelos_(?:event_)?[a-f0-9]{32}$/i.test(reference)) return res.status(400).json({ error: 'Invalid payment reference.' });
    const verified = await paymentGateway.verifyTransaction(reference);
    const settled = await settleFlutterwavePayment(reference, verified);
    if (!settled.alreadyProcessed && settled.userId && settled.push) {
      await deliverPush(settled.userId, settled.push).catch(() => null);
    }
    return res.json({ ok: true, status: 'confirmed', points_credited: settled.points, already_processed: settled.alreadyProcessed });
  } catch (err) {
    const status = err.message === 'TX_NOT_FOUND' ? 404 : 400;
    return res.status(status).json({ error: err.message === 'PAYMENT_NOT_SUCCESSFUL' ? 'Payment has not been confirmed by Flutterwave.' : err.message === 'PAYMENT_FEE_NOT_PASSED' ? 'Flutterwave processing fees were not added to the customer payment. ZP has not been credited. Please contact ZELOS support.' : 'Payment verification failed.' });
  }
});

router.post('/payments/webhook', async (req, res) => {
  try {
    const signature = String(req.headers['verif-hash'] || '');
    const checked = paymentGateway.verifyWebhookSignature(req.body, signature);
    if (!checked.valid) return res.status(401).json({ error: 'Invalid payment signature.' });
    const payload = JSON.parse(Buffer.isBuffer(req.body) ? req.body.toString('utf8') : String(req.body || '{}'));
    if (payload.event !== 'charge.completed' || !payload.data?.tx_ref) return res.json({ received: true });
    const verified = await paymentGateway.verifyTransaction(String(payload.data.tx_ref));
    const settled = await settleFlutterwavePayment(String(payload.data.tx_ref), verified);
    if (!settled.alreadyProcessed && settled.userId && settled.push) {
      await deliverPush(settled.userId, settled.push).catch(() => null);
    }
    return res.json({ received: true, processed: true });
  } catch (err) {
    if (err.message === 'TX_NOT_FOUND') return res.status(404).json({ error: 'Payment reference not found.' });
    console.error('Flutterwave webhook processing failed:', err.message);
    return res.status(400).json({ error: 'Webhook processing failed.' });
  }
});


const USERNAME_COSMETICS = [
  { key: 'name-purple', name: 'Royal Purple', color: '#B58CFF', price: 5, tier: 'Classic', kind: 'colour' },
  { key: 'name-blue', name: 'Electric Blue', color: '#49A6FF', price: 5, tier: 'Classic', kind: 'colour' },
  { key: 'name-green', name: 'Victory Green', color: '#39D98A', price: 10, tier: 'Classic', kind: 'colour' },
  { key: 'name-pink', name: 'Neon Pink', color: '#FF6EC7', price: 10, tier: 'Classic', kind: 'colour' },
  { key: 'name-cyan', name: 'Ice Cyan', color: '#42E8E0', price: 15, tier: 'Rare', kind: 'colour' },
  { key: 'name-red', name: 'Crimson', color: '#FF647C', price: 20, tier: 'Rare', kind: 'colour' },
  { key: 'name-gold', name: 'Champion Gold', color: '#F5C451', price: 25, tier: 'Epic', kind: 'colour' },
  { key: 'name-white', name: 'Platinum', color: '#DCE4F0', price: 30, tier: 'Epic', kind: 'colour' },
];
const STORE_ITEMS = [
  ...USERNAME_COSMETICS,
  { key: 'frame-obsidian', name: 'Obsidian Black', price: 20, kind: 'frame' },
  { key: 'frame-amethyst', name: 'Royal Amethyst', price: 25, kind: 'frame' },
  { key: 'frame-gold', name: 'Imperial Gold', price: 30, kind: 'frame' },
  { key: 'frame-platinum', name: 'Platinum White', price: 40, kind: 'frame' },
  { key: 'shape-rounded-square', name: 'Rounded Square Border', price: 7, kind: 'shape' },
  { key: 'shape-hexagon', name: 'Hexagon Border', price: 12, kind: 'shape' },
  { key: 'pet-dragon', name: 'Inferno Dragon', price: 40, kind: 'pet' },
  { key: 'pet-eagle', name: 'Sky Hunter Eagle', price: 30, kind: 'pet' },
  { key: 'pet-snake', name: 'Emerald Snake', price: 25, kind: 'pet' },
  { key: 'pet-lion', name: 'Royal Lion', price: 30, kind: 'pet' },
  { key: 'profile-bg-obsidian', name: 'Obsidian Arena Profile Background', price: 15, kind: 'background', background: 'radial-gradient(ellipse at 80% 10%,#45316c 0%,#171326 42%,#090b13 100%)' },
  { key: 'profile-bg-neon', name: 'Neon Circuit Profile Background', price: 20, kind: 'background', background: 'linear-gradient(125deg,#071d2b 0%,#102d3d 48%,#35104b 100%)' },
  { key: 'profile-bg-champion', name: 'Champion Gold Profile Background', price: 30, kind: 'background', background: 'radial-gradient(ellipse at 85% 0%,#74521a 0%,#292015 42%,#101014 100%)' },
  { key: 'profile-image-upload', name: 'Personal Profile Photo Upload', price: 20, kind: 'entitlement' },
];

router.get('/store/items', requireAuth, async (req, res) => {
  try {
    const [owned, profile, equipped] = await Promise.all([
      query('SELECT cosmetic_key FROM user_cosmetics WHERE user_id = $1', [req.user.id]),
      query('SELECT username_color FROM users WHERE id = $1', [req.user.id]),
      query('SELECT cosmetic_kind, cosmetic_key FROM user_equipped_cosmetics WHERE user_id = $1', [req.user.id]),
    ]);
    const ownedKeys = new Set(owned.rows.map(row => row.cosmetic_key));
    const equippedByKind = new Map(equipped.rows.map(row => [row.cosmetic_kind, row.cosmetic_key]));
    return res.json({
      items: STORE_ITEMS.map(item => ({ ...item, owned: ownedKeys.has(item.key), equipped: item.kind === 'colour' ? profile.rows[0]?.username_color === item.color : equippedByKind.get(item.kind) === item.key })),
      active_color: profile.rows[0]?.username_color || '#F3F5F9',
      equipped_cosmetics: Object.fromEntries(equippedByKind),
    });
  } catch {
    return res.status(500).json({ error: 'Could not load the ZELOS store.' });
  }
});

router.post('/store/purchase', requireAuth, async (req, res) => {
  try {
    const item = STORE_ITEMS.find(entry => entry.key === String(req.body?.item_key || ''));
    if (!item) return res.status(404).json({ error: 'That store item is unavailable.' });
    const result = await withTransaction(async client => {
      await client.query('SELECT id FROM users WHERE id = $1 FOR UPDATE', [req.user.id]);
      const existing = await client.query('SELECT id FROM user_cosmetics WHERE user_id = $1 AND cosmetic_key = $2', [req.user.id, item.key]);
      if (existing.rows.length) {
        if (item.kind === 'colour') await client.query('UPDATE users SET username_color = $1, updated_at = NOW() WHERE id = $2', [item.color, req.user.id]);
        return { already_owned: true, balance: null };
      }
      const balanceResult = await client.query('SELECT COALESCE(SUM(delta), 0)::int AS balance FROM points_transactions WHERE user_id = $1', [req.user.id]);
      const balance = Number(balanceResult.rows[0]?.balance || 0);
      if (balance < item.price) throw new Error('INSUFFICIENT_ZP');
      await client.query('INSERT INTO points_transactions (user_id, delta, reason) VALUES ($1, $2, $3)', [req.user.id, -item.price, 'Store purchase: ' + item.name]);
      await client.query('INSERT INTO user_cosmetics (user_id, cosmetic_key) VALUES ($1, $2)', [req.user.id, item.key]);
      if (item.kind === 'colour') await client.query('UPDATE users SET username_color = $1, updated_at = NOW() WHERE id = $2', [item.color, req.user.id]);
      if (['frame','pet','shape','background'].includes(item.kind)) {
        await client.query(
          'INSERT INTO user_equipped_cosmetics (user_id, cosmetic_kind, cosmetic_key) VALUES ($1,$2,$3) ON CONFLICT (user_id,cosmetic_kind) DO UPDATE SET cosmetic_key=EXCLUDED.cosmetic_key,equipped_at=NOW()',
          [req.user.id, item.kind, item.key]
        );
      }
      return { already_owned: false, balance: balance - item.price };
    });
    const current = result.balance === null
      ? await query('SELECT COALESCE(SUM(delta), 0)::int AS balance FROM points_transactions WHERE user_id = $1', [req.user.id])
      : null;
    return res.json({ ok: true, item, already_owned: result.already_owned, balance: result.balance ?? current.rows[0].balance });
  } catch (err) {
    if (err.message === 'INSUFFICIENT_ZP') return res.status(409).json({ error: 'You do not have enough ZP for this item.' });
    if (err.code === '23505') return res.status(409).json({ error: 'This item is already in your collection.' });
    return res.status(500).json({ error: 'Could not complete the store purchase.' });
  }
});

router.post('/store/equip', requireAuth, async (req, res) => {
  try {
    const itemKey = String(req.body?.item_key || '');
    const requestedKind = String(req.body?.kind || '');
    const kind = requestedKind || STORE_ITEMS.find(entry => entry.key === itemKey)?.kind || '';
    if (kind === 'colour' && itemKey === '__default__') {
      await query("UPDATE users SET username_color = '#F3F5F9', updated_at = NOW() WHERE id = $1", [req.user.id]);
      return res.json({ ok: true, active_color: '#F3F5F9' });
    }
    if (['frame','pet','shape','background'].includes(kind) && !itemKey) {
      await query('DELETE FROM user_equipped_cosmetics WHERE user_id = $1 AND cosmetic_kind = $2', [req.user.id, kind]);
      return res.json({ ok: true, cosmetic_kind: kind, equipped_key: null });
    }
    const item = STORE_ITEMS.find(entry => entry.key === itemKey && entry.kind === kind);
    if (!item) return res.status(404).json({ error: 'That store item is unavailable.' });
    const owned = await query('SELECT id FROM user_cosmetics WHERE user_id = $1 AND cosmetic_key = $2', [req.user.id, item.key]);
    if (!owned.rows.length) return res.status(403).json({ error: 'You can only equip items you already own.' });
    if (item.kind === 'colour') {
      await query('UPDATE users SET username_color = $1, updated_at = NOW() WHERE id = $2', [item.color, req.user.id]);
      return res.json({ ok: true, active_color: item.color, equipped_key: item.key });
    }
    await query(
      'INSERT INTO user_equipped_cosmetics (user_id, cosmetic_kind, cosmetic_key) VALUES ($1,$2,$3) ON CONFLICT (user_id,cosmetic_kind) DO UPDATE SET cosmetic_key=EXCLUDED.cosmetic_key,equipped_at=NOW()',
      [req.user.id, item.kind, item.key]
    );
    return res.json({ ok: true, cosmetic_kind: item.kind, equipped_key: item.key });
  } catch (err) {
    console.error('ZELOS cosmetic equip failed:', err?.message || 'Unknown error');
    return res.status(500).json({ error: 'Could not update your equipped profile items.' });
  }
});

export default router;
