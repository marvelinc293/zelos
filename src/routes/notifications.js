import express from 'express';
import { query } from '../config/db.js';
import { requireAuth } from '../middleware/auth.js';
import { getPushPublicKey } from '../lib/notifications.js';

const router = express.Router();

router.get('/push-config', requireAuth, (_req, res) => {
  res.json({ public_key: getPushPublicKey(), configured: Boolean(getPushPublicKey()) });
});

router.get('/', requireAuth, async (req, res) => {
  try {
    const [items, counts] = await Promise.all([
      query(`SELECT id, type, title, COALESCE(NULLIF(body,''), message) AS body, data, read_at, created_at
             FROM notifications WHERE user_id=$1 ORDER BY created_at DESC LIMIT 60`, [req.user.id]),
      query(`SELECT
        (SELECT COUNT(*)::int FROM notifications WHERE user_id=$1 AND read_at IS NULL AND type <> 'new_message') AS unread_notifications,
        (SELECT COUNT(*)::int FROM direct_messages WHERE recipient_id=$1 AND read_at IS NULL) AS unread_messages`, [req.user.id])
    ]);
    const unreadNotifications = Number(counts.rows[0]?.unread_notifications || 0);
    const unreadMessages = Number(counts.rows[0]?.unread_messages || 0);
    return res.json({ notifications: items.rows, unread_notifications: unreadNotifications,
      unread_messages: unreadMessages, unread_total: unreadNotifications + unreadMessages });
  } catch (err) {
    return res.status(500).json({ error: 'Could not load notifications.', detail: err.message });
  }
});

router.patch('/read-all', requireAuth, async (req, res) => {
  try {
    await query('UPDATE notifications SET read_at=NOW() WHERE user_id=$1 AND read_at IS NULL', [req.user.id]);
    return res.json({ ok: true });
  } catch { return res.status(500).json({ error: 'Could not mark notifications as read.' }); }
});

router.patch('/:id/read', requireAuth, async (req, res) => {
  try {
    const saved = await query(
      'UPDATE notifications SET read_at=NOW() WHERE id=$1 AND user_id=$2 RETURNING id, read_at',
      [req.params.id, req.user.id]
    );
    if (!saved.rows[0]) return res.status(404).json({ error: 'Notification not found.' });
    return res.json({ notification: saved.rows[0] });
  } catch { return res.status(500).json({ error: 'Could not mark notification as read.' }); }
});

router.post('/push-subscriptions', requireAuth, async (req, res) => {
  try {
    const sub = req.body?.subscription;
    const endpoint = String(sub?.endpoint || '');
    const p256dh = String(sub?.keys?.p256dh || '');
    const auth = String(sub?.keys?.auth || '');
    if (!getPushPublicKey()) return res.status(503).json({ error: 'Browser push is not configured on the server yet.' });
    if (!/^https:\/\//i.test(endpoint) || !p256dh || !auth) return res.status(400).json({ error: 'Invalid browser push subscription.' });
    await query(`INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth)
      VALUES ($1,$2,$3,$4)
      ON CONFLICT (endpoint) DO UPDATE SET user_id=EXCLUDED.user_id,
        p256dh=EXCLUDED.p256dh, auth=EXCLUDED.auth, updated_at=NOW()`,
      [req.user.id, endpoint, p256dh, auth]);
    return res.status(201).json({ ok: true });
  } catch (err) { return res.status(500).json({ error: 'Could not save push subscription.', detail: err.message }); }
});

router.delete('/push-subscriptions', requireAuth, async (req, res) => {
  try {
    const endpoint = String(req.body?.endpoint || '');
    await query('DELETE FROM push_subscriptions WHERE user_id=$1 AND endpoint=$2', [req.user.id, endpoint]);
    return res.json({ ok: true });
  } catch { return res.status(500).json({ error: 'Could not remove push subscription.' }); }
});

export default router;
