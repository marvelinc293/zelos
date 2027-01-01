import express from 'express';
import crypto from 'crypto';
import { AccessToken, LiveKitAPI } from 'livekit-server-sdk';
import { query, withTransaction } from '../config/db.js';
import { requireAuth } from '../middleware/auth.js';

const router = express.Router();
const livekitUrl = () => String(process.env.LIVEKIT_URL || '').replace(/^\uFEFF/, '').trim();
const configured = () => Boolean(livekitUrl() && process.env.LIVEKIT_API_KEY && process.env.LIVEKIT_API_SECRET);
const livekitApi = () => new LiveKitAPI({ host: livekitUrl().replace(/^wss:/, 'https:').replace(/^ws:/, 'http:'), apiKey: process.env.LIVEKIT_API_KEY, secret: process.env.LIVEKIT_API_SECRET });
const roomNameFor = (challengeId, streamId) => 'zelos-match-' + String(challengeId).replace(/[^a-zA-Z0-9-]/g, '') + '-' + streamId;

 
// Authenticated, no-cost diagnostic for LiveKit Cloud token authentication.
// This does not create a room, broadcast, database row, or ZP transaction.
router.get('/diagnostics/livekit', requireAuth, async (_req, res) => {
  try {
    if (!configured()) return res.status(503).json({ ok: false, error: 'LiveKit environment is incomplete.' });
    const wsUrl = livekitUrl();
    const httpUrl = wsUrl.replace(/^wss:/, 'https:').replace(/^ws:/, 'http:');
    const endpoint = new URL('/settings/regions', httpUrl);
    const token = new AccessToken(process.env.LIVEKIT_API_KEY, process.env.LIVEKIT_API_SECRET, {
      identity: 'zelos-livekit-diagnostic',
      name: 'ZELOS diagnostic',
      ttl: 300
    });
    token.addGrant({ roomJoin: true, room: 'zelos-diagnostic-check', canPublish: false, canSubscribe: false });
    const jwt = await token.toJwt();
    const payloadPart = jwt.split('.')[1] || '';
    const payload = JSON.parse(Buffer.from(payloadPart, 'base64url').toString('utf8'));
    const issuerMatchesApiKey = payload.iss === process.env.LIVEKIT_API_KEY;
    const expiresInSeconds = Math.max(0, Number(payload.exp || 0) - Math.floor(Date.now() / 1000));
    const response = await fetch(endpoint, {
      method: 'GET',
      headers: { Authorization: 'Bearer ' + jwt },
      signal: AbortSignal.timeout(10000)
    });
    return res.status(200).json({
      ok: response.ok && issuerMatchesApiKey,
      livekitHost: endpoint.host,
      tokenIssuerMatchesApiKey: issuerMatchesApiKey,
      tokenExpiresInSeconds: expiresInSeconds,
      regionsHttpStatus: response.status,
      livekitAcceptedToken: response.ok,
      diagnostic: response.ok
        ? 'The current server credentials successfully authenticated with LiveKit.'
        : 'LiveKit rejected the test token. Check the API key and secret configured on the server.'
    });
  } catch (err) {
    console.error('ZELOS LiveKit authentication diagnostic failed:', err?.name || 'DIAGNOSTIC_ERROR');
    return res.status(502).json({
      ok: false,
      livekitAcceptedToken: false,
      diagnostic: 'The server could not complete the LiveKit authentication check.',
      errorType: err?.name || 'DIAGNOSTIC_ERROR'
    });
  }
});

// User-created ZELOS screen broadcasts. Public streams are listed; private streams require a share code.
router.post('/broadcasts', requireAuth, async (req,res)=>{
  try{
    if(!configured())return res.status(503).json({error:'ZELOS screen broadcasting is not configured yet.'});
    const visibility=String(req.body?.visibility||'public');
    if(!['public','private'].includes(visibility))return res.status(400).json({error:'Choose public or private visibility.'});
    const minutes=Number(req.body?.minutes);
    if(!Number.isInteger(minutes)||minutes<5||minutes>120||minutes%5!==0)return res.status(400).json({error:'Choose a streaming duration in 5-minute increments (5–120 minutes).'});
    const cost=minutes/5;
    const title=String(req.body?.title||'').trim().slice(0,100)||'ZELOS live screen';
    const coverDataUrl=String(req.body?.cover_data_url||'');
    if(coverDataUrl && (!/^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(coverDataUrl)||coverDataUrl.length>1500000))return res.status(400).json({error:'Choose a valid cover image smaller than 1.1 MB after compression.'});
    const created=await withTransaction(async client=>{
      await client.query('SELECT id FROM users WHERE id=$1 FOR UPDATE',[req.user.id]);
      const balanceResult=await client.query('SELECT COALESCE(SUM(delta),0)::int AS balance FROM points_transactions WHERE user_id=$1',[req.user.id]);
      const balance=Number(balanceResult.rows[0]?.balance||0);
      if(balance<cost)return {error:'INSUFFICIENT_ZP',balance,cost};
      let code=null;
      if(visibility==='private'){
        for(let attempt=0;attempt<5;attempt++){
          const candidate=crypto.randomBytes(4).toString('hex').toUpperCase();
          const exists=await client.query('SELECT 1 FROM private.live_broadcasts WHERE access_code=$1',[candidate]);
          if(!exists.rows[0]){code=candidate;break;}
        }
        if(!code)throw new Error('Could not generate a unique stream access code.');
      }
      const roomName='zelos-broadcast-'+crypto.randomUUID();
      const inserted=await client.query(`INSERT INTO private.live_broadcasts(host_id,title,visibility,access_code,room_name,zp_cost,expires_at,cover_data_url)
        VALUES($1,$2,$3,$4,$5,$6,NOW()+($7 * INTERVAL '1 minute'),$8) RETURNING id,title,visibility,access_code,room_name,zp_cost,created_at,expires_at,cover_data_url`,
        [req.user.id,title,visibility,code,roomName,cost,minutes,coverDataUrl||null]);
      await client.query("INSERT INTO points_transactions(user_id,delta,reason) VALUES($1,$2,$3)",[req.user.id,-cost,'ZELOS screen broadcast: '+minutes+' minutes']);
      return {stream:inserted.rows[0],balance:balance-cost};
    });
    if(created.error)return res.status(402).json({error:'You do not have enough ZP for this streaming duration.',balance:created.balance,required:created.cost});
    const token=new AccessToken(process.env.LIVEKIT_API_KEY,process.env.LIVEKIT_API_SECRET,{identity:req.user.id,name:req.user.display_name||req.user.username,ttl:12*60*60});
    token.addGrant({roomJoin:true,room:created.stream.room_name,canPublish:true,canSubscribe:true});
    return res.status(201).json({stream:created.stream,balance:created.balance,livekit_url:livekitUrl(),token:await token.toJwt()});
  }catch(err){console.error('ZELOS broadcast creation failed:',err?.message||err);return res.status(500).json({error:'Could not create the live broadcast.'});}
});

router.get('/broadcasts', requireAuth, async (_req,res)=>{
  try{
    const rows=await query(`SELECT b.id,b.title,b.host_id,b.created_at,b.published_at,b.expires_at,b.cover_data_url,u.username AS host_username,
      COALESCE(u.display_name,u.username) AS host_name
      FROM private.live_broadcasts b JOIN users u ON u.id=b.host_id
      WHERE b.visibility='public' AND b.status='active' AND b.published_at IS NOT NULL AND b.expires_at>NOW()
      ORDER BY b.published_at DESC LIMIT 100`);
    return res.json({streams:rows.rows});
  }catch(err){console.error('ZELOS public broadcasts list failed:',err?.message||err);return res.status(500).json({error:'Could not load public live streams.'});}
});

router.post('/broadcasts/lookup', requireAuth, async (req,res)=>{
  try{
    const code=String(req.body?.code||'').trim().toUpperCase();
    if(!/^[A-F0-9]{8}$/.test(code))return res.status(400).json({error:'Enter the 8-character private live-stream code.'});
    const found=await query(`SELECT b.id,b.title,b.host_id,b.created_at,b.published_at,b.expires_at,b.cover_data_url,u.username AS host_username,
      COALESCE(u.display_name,u.username) AS host_name
      FROM private.live_broadcasts b JOIN users u ON u.id=b.host_id
      WHERE b.visibility='private' AND b.access_code=$1 AND b.status='active' AND b.published_at IS NOT NULL AND b.expires_at>NOW()`,[code]);
    if(!found.rows[0])return res.status(404).json({error:'No active private live stream was found for that code.'});
    return res.json({stream:found.rows[0]});
  }catch(err){return res.status(500).json({error:'Could not find that live stream.'});}
});

router.get('/broadcasts/:id/token', requireAuth, async (req,res)=>{
  try{
    if(!configured())return res.status(503).json({error:'ZELOS screen broadcasting is not configured yet.'});
    const found=await query('SELECT * FROM private.live_broadcasts WHERE id=$1 AND status=\'active\' AND published_at IS NOT NULL AND expires_at>NOW()',[req.params.id]);
    const stream=found.rows[0];
    if(!stream)return res.status(404).json({error:'This live stream has ended.'});
    const supplied=String(req.query.code||'').trim().toUpperCase();
    if(stream.visibility==='private'&&stream.host_id!==req.user.id&&supplied!==stream.access_code)
      return res.status(403).json({error:'Enter the private stream access code to watch.'});
    const token=new AccessToken(process.env.LIVEKIT_API_KEY,process.env.LIVEKIT_API_SECRET,{identity:req.user.id,name:req.user.display_name||req.user.username,ttl:Math.max(60,Math.floor((new Date(stream.expires_at).getTime()-Date.now())/1000))});
    token.addGrant({roomJoin:true,room:stream.room_name,canPublish:stream.host_id===req.user.id,canSubscribe:true});
    return res.json({livekit_url:livekitUrl(),token:await token.toJwt(),stream});
  }catch(err){console.error('ZELOS broadcast token failed:',err?.message||err);return res.status(500).json({error:'Could not join this live stream.'});}
});

router.post('/broadcasts/:id/published', requireAuth, async (req,res)=>{
  try{
    const found=await query("SELECT id,room_name FROM private.live_broadcasts WHERE id=$1 AND host_id=$2 AND status='active' AND expires_at>NOW()",[req.params.id,req.user.id]);
    const stream=found.rows[0];
    if(!stream)return res.status(404).json({error:'Your active broadcast was not found.'});

    // Never advertise a broadcast as live until LiveKit confirms the host has
    // actually published a video screen-share track into the expected room.
    let host=null;
    for(let attempt=0;attempt<8;attempt++){
      const participants=await livekitApi().room.listParticipants(stream.room_name);
      host=participants.find(participant=>String(participant.identity)===String(req.user.id))||null;
      const tracks=host?.tracks||[];
      const hasScreenVideo=tracks.some(track=>{
        const source=String(track.source??'').toUpperCase();
        const type=String(track.type??'').toUpperCase();
        return source==='3'||source.includes('SCREEN_SHARE')||(type==='1'||type.includes('VIDEO'));
      });
      if(hasScreenVideo){
        const saved=await query("UPDATE private.live_broadcasts SET published_at=COALESCE(published_at,NOW()), expires_at=CASE WHEN published_at IS NULL THEN NOW()+(zp_cost*5*INTERVAL '1 minute') ELSE expires_at END WHERE id=$1 AND host_id=$2 AND status='active' AND expires_at>NOW() RETURNING id,published_at,expires_at",[req.params.id,req.user.id]);
        if(!saved.rows[0])return res.status(404).json({error:'Your active broadcast was not found.'});
        return res.json({ok:true,verified:true,published_at:saved.rows[0].published_at,expires_at:saved.rows[0].expires_at});
      }
      await new Promise(resolve=>setTimeout(resolve,500));
    }
    return res.status(409).json({error:'ZELOS connected to LiveKit, but no screen video track was detected. Keep screen sharing active and try again.',verified:false,hostConnected:Boolean(host)});
  }catch(err){
    console.error('ZELOS broadcast publish verification failed:',err?.message||err);
    return res.status(502).json({error:'ZELOS could not verify that your screen reached LiveKit. Your broadcast has not been listed as live.'});
  }
});

router.post('/broadcasts/:id/cancel', requireAuth, async (req,res)=>{
  try{
    const refunded=await withTransaction(async client=>{
      const found=await client.query("SELECT * FROM private.live_broadcasts WHERE id=$1 AND host_id=$2 FOR UPDATE",[req.params.id,req.user.id]);
      const stream=found.rows[0];
      if(!stream||stream.status!=='active'||stream.published_at||stream.refunded_at||new Date(stream.created_at).getTime()<Date.now()-3*60*1000)return null;
      await client.query("UPDATE private.live_broadcasts SET status='ended',ended_at=NOW(),refunded_at=NOW(),cover_data_url=NULL WHERE id=$1",[stream.id]);
      await client.query("INSERT INTO points_transactions(user_id,delta,reason) VALUES($1,1,'ZELOS broadcast setup refund')",[req.user.id]);
      const balance=await client.query('SELECT COALESCE(SUM(delta),0)::int AS balance FROM points_transactions WHERE user_id=$1',[req.user.id]);
      return {room_name:stream.room_name,balance:Number(balance.rows[0].balance)};
    });
    if(!refunded)return res.status(409).json({error:'This broadcast is no longer eligible for an automatic setup refund.'});
    if(configured())await livekitApi().room.deleteRoom(refunded.room_name).catch(()=>null);
    return res.json({ok:true,refunded:true,balance:refunded.balance});
  }catch(err){console.error('ZELOS broadcast setup refund failed:',err?.message||err);return res.status(500).json({error:'Could not refund failed broadcast setup.'});}
});

router.post('/broadcasts/:id/end', requireAuth, async (req,res)=>{
  try{
    const ended=await query("UPDATE private.live_broadcasts SET status='ended',ended_at=NOW(),cover_data_url=NULL WHERE id=$1 AND host_id=$2 AND status='active' RETURNING room_name",[req.params.id,req.user.id]);
    if(!ended.rows[0])return res.status(404).json({error:'Active broadcast not found or you are not its host.'});
    if(configured())await livekitApi().room.deleteRoom(ended.rows[0].room_name).catch(()=>null);
    return res.json({ok:true});
  }catch(err){return res.status(500).json({error:'Could not end the broadcast.'});}
});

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
      if (!challenge.challenger_team_name || !challenge.challenger_team_logo_url || !challenge.challenged_team_name || !challenge.challenged_team_logo_url || !challenge.match_started_at) return { error: 'TEAMS_REQUIRED' };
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
    const errors = { NOT_FOUND: [404, 'Challenge not found.'], NOT_ACCEPTED: [409, 'Only accepted challenges can be streamed.'], TEAMS_REQUIRED: [409, 'Both players must submit their team name and logo and start the match before streaming.'], FORBIDDEN: [403, 'Only a participant in this challenge can start its stream.'], COMPLETED: [409, 'This challenge result is already confirmed.'], STREAM_ACTIVE: [409, 'A stream is already active for this match.'] };
    if (started.error) {
      if (started.error === 'INSUFFICIENT_ZP') return res.status(402).json({ error: 'You do not have enough ZP for this stream.', balance: started.balance, required: started.cost });
      const [status, message] = errors[started.error]; return res.status(status).json({ error: message });
    }
    const token = new AccessToken(process.env.LIVEKIT_API_KEY, process.env.LIVEKIT_API_SECRET, { identity: req.user.id, name: req.user.display_name || req.user.username, ttl: started.stream.duration_minutes * 60 });
    token.addGrant({ roomJoin: true, room: started.stream.room_name, canPublish: true, canSubscribe: true });
    return res.status(201).json({ stream: started.stream, balance: started.balance, livekit_url: livekitUrl(), token: await token.toJwt(), publish: true });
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
    return res.json({ livekit_url: livekitUrl(), token: await token.toJwt(), stream });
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
  const expired = await query("UPDATE private.live_match_streams SET status='expired',ended_at=NOW() WHERE status='active' AND expires_at<=NOW() RETURNING room_name");
  const expiredBroadcasts = await query("UPDATE private.live_broadcasts SET status='expired',ended_at=NOW(),cover_data_url=NULL WHERE status='active' AND expires_at<=NOW() RETURNING room_name");
  if (!configured()) return;
  await Promise.all([...expired.rows,...expiredBroadcasts.rows].map(row => livekitApi().room.deleteRoom(row.room_name).catch(() => null)));
}

export default router;
