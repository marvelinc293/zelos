import express from 'express';
import { AccessToken, LiveKitAPI } from 'livekit-server-sdk';
import { query, withTransaction } from '../config/db.js';
import { requireAuth } from '../middleware/auth.js';

const router = express.Router();
const configured = () => Boolean(process.env.LIVEKIT_URL && process.env.LIVEKIT_API_KEY && process.env.LIVEKIT_API_SECRET);
const livekitApi = () => new LiveKitAPI({ host: String(process.env.LIVEKIT_URL || '').replace(/^wss:/, 'https:').replace(/^ws:/, 'http:'), apiKey: process.env.LIVEKIT_API_KEY, secret: process.env.LIVEKIT_API_SECRET });
const roomNameFor = (challengeId, streamId) => 'zelos-match-' + String(challengeId).replace(/[^a-zA-Z0-9-]/g, '') + '-' + streamId;

router.post('/challenges/:id/start', requireAuth, async (req, res) => {
  try {
    if (!configured()) return res.status(503).json({ error: 'ZELOS public streaming is not configured yet.' });
    const minutes = Number(req.body?.minutes);
    if (!Number.isInteger(minutes) || minutes < 5 || minutes > 120 || minutes % 5 !== 0) return res.status(400).json({ error: 'Choose a streaming duration in 5-minute increments (5–120 minutes).' });
    const cost = minutes / 5;
    const started = await withTransaction(async client => {
      const found = await client.query('SELECT * FROM user_challenges WHERE id=$1 FOR UPDATE', [req.params.id]);
      const challenge = found.rows[0];
      if (!challenge) return { error: 'NOT_FOUND' };
      if (challenge.status !== 'accepted') return { error: 'NOT_ACCEPTED' };
      if (![challenge.challenger_id, challenge.challenged_id].includes(req.user.id)) return { error: 'FORBIDDEN' };
      if (challenge.result_status === 'completed') return { error: 'COMPLETED' };
      await client.query('SELECT id FROM users WHERE id=$1 FOR UPDATE', [req.user.id]);
      const balanceResult = await client.query('SELECT COALESCE(SUM(delta),0)::int AS balance FROM points_transactions WHERE user_id=$1', [req.user.id]);
      const balance = Number(balanceResult.rows[0]?.balance || 0);
      if (balance < cost) return { error: 'INSUFFICIENT_ZP', balance, cost };
      const existing = await client.query("SELECT id FROM private.live_match_streams WHERE challenge_id=$1 AND status='active' AND expires_at>NOW() FOR UPDATE", [challenge.id]);
      if (existing.rows[0]) return { error: 'STREAM_ACTIVE' };
      const inserted = await client.query("INSERT INTO private.live_match_streams(challenge_id,host_id,room_name,duration_minutes,zp_cost,status,expires_at) VALUES($1,$2,'pending',$3,$4,'active',NOW()+($3 * INTERVAL '1 minute')) RETURNING id,room_name,duration_minutes,zp_cost,started_at,expires_at", [challenge.id, req.user.id, minutes, cost]);
      const stream = inserted.rows[0];
      const roomName = roomNameFor(challenge.id, stream.id);
      await client.query('UPDATE private.live_match_streams SET room_name=$1 WHERE id=$2', [roomName, stream.id]);
      await client.query('INSERT INTO points_transactions(user_id,delta,reason) VALUES($1,$2,$3)', [req.user.id, -cost, 'ZELOS match stream: ' + minutes + ' minutes']);
      return { stream: { ...stream, room_name: roomName }, balance: balance - cost };
    });
    const errors = { NOT_FOUND: [404, 'Challenge not found.'], NOT_ACCEPTED: [409, 'Only accepted challenges can be streamed.'], FORBIDDEN: [403, 'Only a participant in this challenge can start its stream.'], COMPLETED: [409, 'This challenge result is already confirmed.'], STREAM_ACTIVE: [409, 'A stream is already active for this match.'] };
    if (started.error) {
      if (started.error === 'INSUFFICIENT_ZP') return res.status(402).json({ error: 'You do not have enough ZP for this stream.', balance: started.balance, required: started.cost });
      const [status, message] = errors[started.error]; return res.status(status).json({ error: message });
    }
    const token = new AccessToken(process.env.LIVEKIT_API_KEY, process.env.LIVEKIT_API_SECRET, { identity: req.user.id, name: req.user.display_name || req.user.username, ttl: started.stream.duration_minutes * 60 });
    token.addGrant({ roomJoin: true, room: started.stream.room_name, canPublish: true, canSubscribe: true });
    return res.status(201).json({ stream: started.stream, balance: started.balance, livekit_url: process.env.LIVEKIT_URL, token: await token.toJwt(), publish: true });
  } catch (err) { console.error('ZELOS LiveKit stream start failed:', err?.message || err); return res.status(500).json({ error: 'Could not start the match stream.' }); }
});

router.get('/active', requireAuth, async (_req, res) => {
  try {
    const rows = await query(
      "SELECT s.id,s.challenge_id,s.host_id,s.room_name,s.duration_minutes,s.zp_cost,s.started_at,s.expires_at,g.name AS game_name,u.username AS host_username,u.display_name AS host_name FROM private.live_match_streams s JOIN user_challenges c ON c.id=s.challenge_id JOIN games g ON g.id=c.game_id JOIN users u ON u.id=s.host_id WHERE s.status='active' AND s.expires_at>NOW() ORDER BY s.started_at DESC LIMIT 100");
    return res.json({ streams: rows.rows });
  } catch (err) {
    console.error('ZELOS active match streams failed:', err?.message || err);
    return res.status(500).json({ error: 'Could not load live match streams.' });
  }
});

router.get('/:streamId/token', requireAuth, async (req, res) => {
  try {
    if (!configured()) return res.status(503).json({ error: 'ZELOS public streaming is not configured yet.' });
    const found = await query("SELECT s.*,u.username,u.display_name FROM private.live_match_streams s JOIN users u ON u.id=s.host_id WHERE s.id=$1 AND s.status='active' AND s.expires_at>NOW()", [req.params.streamId]);
    const stream = found.rows[0]; if (!stream) return res.status(404).json({ error: 'This match stream has ended.' });
    const token = new AccessToken(process.env.LIVEKIT_API_KEY, process.env.LIVEKIT_API_SECRET, { identity: req.user.id, name: req.user.display_name || req.user.username, ttl: Math.max(60, Math.floor((new Date(stream.expires_at).getTime() - Date.now()) / 1000)) });
    token.addGrant({ roomJoin: true, room: stream.room_name, canPublish: stream.host_id === req.user.id, canSubscribe: true });
    return res.json({ livekit_url: process.env.LIVEKIT_URL, token: await token.toJwt(), stream });
  } catch (err) { console.error('ZELOS LiveKit viewer token failed:', err?.message || err); return res.status(500).json({ error: 'Could not join this match stream.' }); }
});

router.post('/:streamId/published', requireAuth, async (req, res) => {
  try {
    const result = await query("UPDATE private.live_match_streams SET published_at=COALESCE(published_at,NOW()) WHERE id=$1 AND host_id=$2 AND status='active' AND expires_at>NOW() RETURNING id", [req.params.streamId, req.user.id]);
    if (!result.rows[0]) return res.status(404).json({ error: 'Active stream not found.' });
    return res.json({ ok: true });
  } catch (err) {
    return res.status(500).json({ error: 'Could not confirm the broadcast.' });
  }
});

router.post('/:streamId/cancel', requireAuth, async (req, res) => {
  try {
    const refunded = await withTransaction(async client => {
      const found = await client.query("SELECT * FROM private.live_match_streams WHERE id=$1 AND host_id=$2 FOR UPDATE", [req.params.streamId, req.user.id]);
      const stream = found.rows[0];
      if (!stream || stream.status !== 'active' || stream.published_at || new Date(stream.started_at).getTime() < Date.now() - 3 * 60 * 1000) return null;
      await client.query("UPDATE private.live_match_streams SET status='ended',ended_at=NOW(),refunded_at=NOW() WHERE id=$1", [stream.id]);
      await client.query('INSERT INTO points_transactions(user_id,delta,reason) VALUES($1,$2,$3)', [req.user.id, Number(stream.zp_cost), 'ZELOS match stream setup refund']);
      const balance = await client.query('SELECT COALESCE(SUM(delta),0)::int AS balance FROM points_transactions WHERE user_id=$1', [req.user.id]);
      return { room_name: stream.room_name, balance: Number(balance.rows[0].balance) };
    });
    if (!refunded) return res.status(409).json({ error: 'This stream can no longer be automatically refunded.' });
    if (configured()) await livekitApi().room.deleteRoom(refunded.room_name).catch(() => null);
    return res.json({ ok: true, refunded: true, balance: refunded.balance });
  } catch (err) {
    console.error('ZELOS LiveKit stream cancellation failed:', err?.message || err);
    return res.status(500).json({ error: 'Could not cancel the stream setup.' });
  }
});

router.post('/:streamId/end', requireAuth, async (req, res) => {
  try {
    const ended = await query("UPDATE private.live_match_streams SET status='ended',ended_at=NOW() WHERE id=$1 AND host_id=$2 AND status='active' RETURNING room_name", [req.params.streamId, req.user.id]);
    if (!ended.rows[0]) return res.status(404).json({ error: 'Active stream not found or you are not its host.' });
    if (configured()) await livekitApi().room.deleteRoom(ended.rows[0].room_name).catch(() => null);
    return res.json({ ok: true });
  } catch (err) { console.error('ZELOS LiveKit stream end failed:', err?.message || err); return res.status(500).json({ error: 'Could not end the match stream.' }); }
});

export async function expireLiveMatchStreams() {
  if (!configured()) return;
  const expired = await query("UPDATE private.live_match_streams SET status='expired',ended_at=NOW() WHERE status='active' AND expires_at<=NOW() RETURNING room_name");
  await Promise.all(expired.rows.map(row => livekitApi().room.deleteRoom(row.room_name).catch(() => null)));
}

export default router;
