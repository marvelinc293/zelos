import webpush from 'web-push';
import { query } from '../config/db.js';

const publicKey = process.env.VAPID_PUBLIC_KEY || '';
const privateKey = process.env.VAPID_PRIVATE_KEY || '';
const subject = process.env.VAPID_SUBJECT || 'mailto:support@zelos.name.ng';
const pushReady = Boolean(publicKey && privateKey);
if (pushReady) webpush.setVapidDetails(subject, publicKey, privateKey);

export async function createNotification(client, userId, { type, title, body = '', data = {}, dedupeKey = null }) {
  const saved = await client.query(
    `INSERT INTO notifications (user_id, type, title, message, body, data, dedupe_key)
     VALUES ($1,$2,$3,$4,$4,$5::jsonb,$6)
     ON CONFLICT (user_id, dedupe_key) WHERE dedupe_key IS NOT NULL
     DO UPDATE SET title=EXCLUDED.title, message=EXCLUDED.message, body=EXCLUDED.body
     RETURNING id, user_id, type, title, body, data, read_at, created_at`,
    [userId, type, title, body, JSON.stringify(data), dedupeKey]
  );
  return saved.rows[0];
}

export async function deliverPush(userId, payload) {
  if (!pushReady) return { delivered: 0, configured: false };
  const subscriptions = await query(
    'SELECT id, endpoint, p256dh, auth FROM push_subscriptions WHERE user_id=$1',
    [userId]
  );
  let delivered = 0;
  await Promise.all(subscriptions.rows.map(async sub => {
    try {
      await webpush.sendNotification(
        { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
        JSON.stringify(payload),
        { TTL: 60 * 60 * 24, urgency: 'high' }
      );
      delivered += 1;
    } catch (err) {
      if (err.statusCode === 404 || err.statusCode === 410) {
        await query('DELETE FROM push_subscriptions WHERE id=$1', [sub.id]);
      } else {
        console.error('ZELOS push delivery failed:', err.statusCode || 'PUSH_ERROR');
      }
    }
  }));
  return { delivered, configured: true };
}

export function getPushPublicKey() { return pushReady ? publicKey : ''; }
