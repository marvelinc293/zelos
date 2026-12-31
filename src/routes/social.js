import express from 'express';
import crypto from 'crypto';
import { query, withTransaction } from '../config/db.js';
import { requireAuth } from '../middleware/auth.js';
import { deliverPush } from '../lib/notifications.js';
import { awardFirstTimeOverallTopThree } from '../lib/leaderboardRewards.js';
import { attachUploadHash, singleImageUpload } from '../middleware/upload.js';

const router = express.Router();

async function recordCompletedGameReward(client, userId, sourceType, sourceId) {
  const inserted = await client.query(`
    INSERT INTO private.user_game_completion_records(user_id,source_type,source_id)
    VALUES($1,$2,$3) ON CONFLICT DO NOTHING RETURNING user_id
  `, [userId, sourceType, sourceId]);
  if (!inserted.rows[0]) return false;
  const progress = await client.query(`
    INSERT INTO private.user_game_reward_progress(user_id,completed_games)
    VALUES($1,1)
    ON CONFLICT(user_id) DO UPDATE
      SET completed_games=private.user_game_reward_progress.completed_games+1,
          updated_at=NOW()
    RETURNING completed_games
  `, [userId]);
  const completedGames = Number(progress.rows[0]?.completed_games || 0);
  if (!completedGames || completedGames % 10 !== 0) return false;
  const milestone = await client.query(`
    INSERT INTO private.user_game_reward_milestones(user_id,milestone_games)
    VALUES($1,$2) ON CONFLICT DO NOTHING RETURNING milestone_games
  `, [userId, completedGames]);
  if (!milestone.rows[0]) return false;
  await client.query(
    "INSERT INTO points_transactions(user_id,delta,reason) VALUES($1,3,$2)",
    [userId, '10 completed games reward (' + completedGames + ' games)']
  );
  return true;
}

async function recordConfirmedChallengeOutcome(client, challenge, scoreA, scoreB, winnerId) {
  const participants = [challenge.challenger_id, challenge.challenged_id];
  for (const userId of participants) {
    await recordCompletedGameReward(client, userId, 'challenge', challenge.id);
  }
  for (const userId of participants) {
    const isWinner = Boolean(winnerId && winnerId === userId);
    const isDraw = !winnerId;
    await client.query(`
      INSERT INTO player_stats (user_id, game_id, wins, losses, draws, points, elo_rating)
      VALUES ($1,$2,0,0,0,0,1200) ON CONFLICT DO NOTHING
    `, [userId, challenge.game_id]);
    await client.query(`
      UPDATE player_stats SET
        wins = wins + $1, losses = losses + $2, draws = draws + $3,
        elo_rating = GREATEST(100, COALESCE(elo_rating,1200) +
          CASE WHEN $1=1 THEN 10 WHEN $3=1 THEN 5 ELSE 0 END),
        updated_at = NOW()
      WHERE user_id=$4 AND game_id=$5
    `, [isWinner?1:0, winnerId&&!isWinner?1:0, isDraw?1:0, userId, challenge.game_id]);
  }
  if (winnerId) {
    await client.query(
      "INSERT INTO points_transactions (user_id, delta, reason) VALUES ($1, 3, $2)",
      [winnerId, 'Challenge victory reward: ' + challenge.id + ' (' + scoreA + '–' + scoreB + ')']
    );
  }
  const jobs = [];
  for (const userId of participants) {
    const isWinner = Boolean(winnerId && winnerId === userId);
    const isDraw = !winnerId;
    const myScore = userId === challenge.challenger_id ? scoreA : scoreB;
    const opponentScore = userId === challenge.challenger_id ? scoreB : scoreA;
    const title = isDraw ? 'MATCH DRAW — ' + scoreA + '–' + scoreB
      : isWinner ? '🏆 VICTORY! You won ' + myScore + '–' + opponentScore
      : 'DEFEAT — ' + myScore + '–' + opponentScore;
    const body = isDraw
      ? 'Your challenge ended in a draw. The result is now recorded in your game statistics.'
      : isWinner
        ? 'Congratulations! Your challenge win has been recorded in your profile and game statistics. 3 ZP has been added to your balance.'
        : 'Your challenge result has been recorded in your profile and game statistics. You can review your match history any time.';
    await client.query(`
      INSERT INTO notifications(user_id,type,title,message,body,data)
      VALUES($1,'challenge_result',$2,$3,$3,$4::jsonb)
    `, [userId, title, body, JSON.stringify({
      challenge_id: challenge.id, result_status: 'completed', score_challenger: scoreA,
      score_challenged: scoreB, winner_id: winnerId, outcome: isDraw?'draw':isWinner?'win':'loss',
      zp_awarded: isWinner?3:0
    })]);
    jobs.push({userId,payload:{title,body,url:'/?scheduled-games',tag:'challenge-result-'+challenge.id}});
  }
  await client.query(`
    INSERT INTO challenge_result_audit(challenge_id,actor_id,action,previous_state,new_state,reason)
    VALUES($1,$2,'challenge_outcome_recorded',$3::jsonb,$4::jsonb,$5)
  `, [challenge.id, winnerId || challenge.challenger_id,
    JSON.stringify({result_status:'awaiting_opponent'}),
    JSON.stringify({result_status:'completed',score_challenger:scoreA,score_challenged:scoreB,winner_id:winnerId,
      stats_updated:true,zp_reward:winnerId?3:0}),
    'Confirmed challenge outcome applied to both players’ game statistics; winner reward issued once.']);
  return jobs;
}

async function acceptUnopposedChallengeResult(client, challenge, submission) {
  const scoreA=Number(submission.score_challenger),scoreB=Number(submission.score_challenged);
  const winnerId=scoreA>scoreB?challenge.challenger_id:scoreB>scoreA?challenge.challenged_id:null;
  const updated=await client.query(`
    UPDATE user_challenges
    SET result_status='completed',result_score_challenger=$1,result_score_challenged=$2,
        result_winner_id=$3,result_completed_at=NOW(),updated_at=NOW()
    WHERE id=$4 AND result_status='awaiting_opponent'
    RETURNING id
  `,[scoreA,scoreB,winnerId,challenge.id]);
  if(!updated.rows[0])return null;
  const jobs=await recordConfirmedChallengeOutcome(client,challenge,scoreA,scoreB,winnerId);
  return {challenge_id:challenge.id,result_status:'completed',score_challenger:scoreA,
    score_challenged:scoreB,winner_id:winnerId,jobs};
}
export async function processChallengeResultDeadlines() {
  const due=await query(`
    SELECT c.id
    FROM user_challenges c
    WHERE c.status='accepted' AND c.result_status='awaiting_opponent'
      AND (SELECT MIN(s.created_at) FROM challenge_result_submissions s WHERE s.challenge_id=c.id)
          <= NOW()-INTERVAL '3 hours'
    ORDER BY c.updated_at ASC
    LIMIT 100
  `);
  let resolved=0;
  for(const item of due.rows){
    const result=await withTransaction(async client=>{
      const found=await client.query('SELECT * FROM user_challenges WHERE id=$1 FOR UPDATE',[item.id]);
      const challenge=found.rows[0];
      if(!challenge||challenge.status!=='accepted'||challenge.result_status!=='awaiting_opponent')return null;
      const submissions=await client.query(`
        SELECT DISTINCT ON(submitted_by) * FROM challenge_result_submissions
        WHERE challenge_id=$1 ORDER BY submitted_by,created_at DESC
      `,[challenge.id]);
      if(submissions.rows.length!==1)return null;
      const first=submissions.rows[0];
      if(Date.now()<new Date(first.created_at).getTime()+3*60*60*1000)return null;
      return acceptUnopposedChallengeResult(client,challenge,first);
    });
    if(result){
      await Promise.all(result.jobs.map(job=>deliverPush(job.userId,job.payload).catch(()=>null)));
      resolved++;
    }
  }
  // Reconcile already-confirmed challenges created before outcome accounting was added.
  const unrecorded=await query(`
    SELECT c.id FROM user_challenges c
    WHERE c.status='accepted' AND c.result_status='completed'
      AND c.result_score_challenger IS NOT NULL AND c.result_score_challenged IS NOT NULL
      AND NOT EXISTS (
        SELECT 1 FROM challenge_result_audit a
        WHERE a.challenge_id=c.id AND a.action='challenge_outcome_recorded'
      )
    ORDER BY c.result_completed_at ASC NULLS FIRST
    LIMIT 100
  `);
  let backfilled=0;
  for(const item of unrecorded.rows){
    const result=await withTransaction(async client=>{
      const found=await client.query('SELECT * FROM user_challenges WHERE id=$1 FOR UPDATE',[item.id]);
      const challenge=found.rows[0];
      if(!challenge||challenge.result_status!=='completed'||challenge.result_score_challenger===null||challenge.result_score_challenged===null)return null;
      const marker=await client.query(
        "SELECT 1 FROM challenge_result_audit WHERE challenge_id=$1 AND action='challenge_outcome_recorded' LIMIT 1",
        [challenge.id]);
      if(marker.rows[0])return null;
      return recordConfirmedChallengeOutcome(client,challenge,
        Number(challenge.result_score_challenger),Number(challenge.result_score_challenged),challenge.result_winner_id);
    });
    if(result){
      await Promise.all(result.map(job=>deliverPush(job.userId,job.payload).catch(()=>null)));
      backfilled++;
    }
  }
  return {resolved,backfilled};
}

let callSchemaReady;
async function ensureCallSchema() {
  if (!callSchemaReady) callSchemaReady = query(`
    CREATE TABLE IF NOT EXISTS direct_calls (
      id TEXT PRIMARY KEY,
      caller_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      callee_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      call_type TEXT NOT NULL CHECK (call_type IN ('voice','video')),
      status TEXT NOT NULL DEFAULT 'ringing' CHECK (status IN ('ringing','accepted','rejected','ended','missed')),
      offer JSONB,
      answer JSONB,
      caller_ice JSONB NOT NULL DEFAULT '[]'::jsonb,
      callee_ice JSONB NOT NULL DEFAULT '[]'::jsonb,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      ended_at TIMESTAMPTZ
    );
    CREATE INDEX IF NOT EXISTS direct_calls_callee_active_idx
      ON direct_calls(callee_id, created_at DESC) WHERE status IN ('ringing','accepted');
    CREATE INDEX IF NOT EXISTS direct_calls_caller_active_idx
      ON direct_calls(caller_id, created_at DESC) WHERE status IN ('ringing','accepted');
  `);
  return callSchemaReady;
}

router.get('/leaderboards', async (req, res) => {
  try {
    const gameId = req.query.game_id ? Number.parseInt(req.query.game_id, 10) : null;
    const limit = Math.min(Math.max(Number.parseInt(req.query.limit, 10) || 50000, 1), 50000);
    if (req.query.game_id && !Number.isInteger(gameId)) {
      return res.status(400).json({ error: 'Invalid game_id.' });
    }
    const params = gameId ? [gameId, limit] : [limit];
    const limitParam = gameId ? '$2' : '$1';
    const gameJoin = gameId ? 'AND ps.game_id = $1' : '';
    const rows = await query(
      `SELECT u.id, u.username, u.display_name, u.avatar_url, u.username_color,
              (SELECT COALESCE(jsonb_object_agg(uc.cosmetic_kind,uc.cosmetic_key),'{}'::jsonb)
                 FROM user_equipped_cosmetics uc WHERE uc.user_id=u.id) AS equipped_cosmetics,
              COALESCE(SUM(ps.wins),0)::int AS wins, COALESCE(SUM(ps.losses),0)::int AS losses,
              COALESCE(SUM(ps.draws),0)::int AS draws,
              (COALESCE(SUM(ps.wins),0) * 3 + COALESCE(SUM(ps.draws),0))::int AS points,
              (COALESCE(SUM(ps.wins),0) + COALESCE(SUM(ps.losses),0) + COALESCE(SUM(ps.draws),0))::int AS matches,
              ROUND((COALESCE(SUM(ps.wins),0) * 3.0 + COALESCE(SUM(ps.draws),0)) /
                NULLIF(COALESCE(SUM(ps.wins),0) + COALESCE(SUM(ps.losses),0) + COALESCE(SUM(ps.draws),0),0), 2) AS average_points_per_game,
              GREATEST(100, 100 + COALESCE(SUM(ps.wins),0) * 10 + COALESCE(SUM(ps.draws),0) * 5)::int AS elo_rating
       FROM users u
       LEFT JOIN player_stats ps ON ps.user_id = u.id ${gameJoin}
       LEFT JOIN games g ON g.id = ps.game_id
       WHERE u.username NOT LIKE 'closed\\_%'
       GROUP BY u.id, u.username, u.display_name, u.avatar_url, u.username_color
       ORDER BY points DESC, elo_rating DESC, wins DESC, matches DESC, lower(u.username) ASC
       LIMIT ${limitParam}`,
      params
    );
    const overall = await query(
      `SELECT u.id, u.username, u.display_name, u.avatar_url, u.username_color,
              (SELECT COALESCE(jsonb_object_agg(uc.cosmetic_kind,uc.cosmetic_key),'{}'::jsonb)
                 FROM user_equipped_cosmetics uc WHERE uc.user_id=u.id) AS equipped_cosmetics,
              COALESCE(SUM(ps.wins),0)::int AS wins, COALESCE(SUM(ps.losses),0)::int AS losses,
              COALESCE(SUM(ps.draws),0)::int AS draws,
              (COALESCE(SUM(ps.wins),0) * 3 + COALESCE(SUM(ps.draws),0))::int AS points,
              (COALESCE(SUM(ps.wins),0) + COALESCE(SUM(ps.losses),0) + COALESCE(SUM(ps.draws),0))::int AS matches,
              ROUND((COALESCE(SUM(ps.wins),0) * 3.0 + COALESCE(SUM(ps.draws),0)) /
                NULLIF(COALESCE(SUM(ps.wins),0) + COALESCE(SUM(ps.losses),0) + COALESCE(SUM(ps.draws),0),0), 2) AS average_points_per_game,
              GREATEST(100, 100 + COALESCE(SUM(ps.wins),0) * 10 + COALESCE(SUM(ps.draws),0) * 5)::int AS elo_rating
       FROM users u
       LEFT JOIN player_stats ps ON ps.user_id = u.id
       WHERE u.username NOT LIKE 'closed\\_%'
       GROUP BY u.id, u.username, u.display_name, u.avatar_url, u.username_color
       ORDER BY points DESC, elo_rating DESC, wins DESC, matches DESC, lower(u.username) ASC LIMIT $1`,
      [limit]
    );
    await awardFirstTimeOverallTopThree();
    return res.json({ leaderboard: rows.rows, overall: overall.rows });
  } catch (err) {
    return res.status(500).json({ error: 'Could not load leaderboards.' });
  }
});

router.get('/messages', requireAuth, async (req,res) => {
  try {
    const rows = await query(
      `SELECT peer.id, peer.username, peer.display_name, peer.avatar_url, latest.body AS last_message, latest.created_at,
              (SELECT COUNT(*)::int FROM direct_messages dm WHERE dm.sender_id=peer.id AND dm.recipient_id=$1 AND dm.read_at IS NULL) AS unread_count
       FROM (
         SELECT DISTINCT ON (peer_id) peer_id, body, created_at FROM (
           SELECT CASE WHEN sender_id=$1 THEN recipient_id ELSE sender_id END AS peer_id, body, created_at
           FROM direct_messages WHERE sender_id=$1 OR recipient_id=$1
         ) messages ORDER BY peer_id, created_at DESC
       ) latest JOIN users peer ON peer.id=latest.peer_id
       ORDER BY latest.created_at DESC LIMIT 100`, [req.user.id]
    );
    return res.json({conversations:rows.rows});
  } catch { return res.status(500).json({error:'Could not load conversations.'}); }
});

router.get('/messages/:username', requireAuth, async (req, res) => {
  try {
    const username = String(req.params.username || '').trim().toLowerCase();
    const peer = await query('SELECT id, username, display_name, avatar_url, username_color FROM users WHERE lower(username) = lower($1)', [username]);
    if (!peer.rows[0]) return res.status(404).json({ error: 'User not found.' });
    const equipped = await query('SELECT cosmetic_kind,cosmetic_key FROM user_equipped_cosmetics WHERE user_id=$1',[peer.rows[0].id]);
    const [rows] = await Promise.all([
      query(
        `SELECT id, sender_id, recipient_id, body, delivered_at, read_at, created_at
         FROM direct_messages
         WHERE (sender_id = $1 AND recipient_id = $2) OR (sender_id = $2 AND recipient_id = $1)
         ORDER BY created_at ASC LIMIT 200`,
        [req.user.id, peer.rows[0].id]
      ),
      query(
        'UPDATE direct_messages SET delivered_at=COALESCE(delivered_at,NOW()) WHERE sender_id=$1 AND recipient_id=$2 AND delivered_at IS NULL',
        [peer.rows[0].id,req.user.id]
      ),
      query(
        'UPDATE direct_messages SET read_at=COALESCE(read_at,NOW()) WHERE sender_id=$1 AND recipient_id=$2 AND read_at IS NULL',
        [peer.rows[0].id,req.user.id]
      ),
      query(
        "UPDATE notifications SET read_at=COALESCE(read_at,NOW()) WHERE user_id=$1 AND type='new_message' AND data->>'username'=$2 AND read_at IS NULL",
        [req.user.id, username]
      )
    ]);
    const openedAt=new Date().toISOString();
    const messages=rows.rows.map(message=>message.sender_id===peer.rows[0].id?{...message,delivered_at:message.delivered_at||openedAt,read_at:message.read_at||openedAt}:message);
    return res.json({ peer: {...peer.rows[0],equipped_cosmetics:Object.fromEntries(equipped.rows.map(row=>[row.cosmetic_kind,row.cosmetic_key]))}, messages });
  } catch {
    return res.status(500).json({ error: 'Could not load messages.' });
  }
});

router.post('/messages/:username', requireAuth, async (req, res) => {
  try {
    const username = String(req.params.username || '').trim().toLowerCase();
    const body = String(req.body?.body || '').trim();
    if (!body || body.length > 4000) return res.status(400).json({ error: 'Message must be between 1 and 4000 characters.' });
    // Resolve the recipient, save the message and create its in-app notification
    // in one database round-trip. Push delivery remains asynchronous and never
    // delays the sender's acknowledgement.
    const saved = await query(
      `WITH recipient AS (
         SELECT id FROM users WHERE username=$1
       ), sender AS (
         SELECT username,COALESCE(display_name,username,'A ZELOS user') AS display_name
         FROM users WHERE id=$2
       ), inserted AS (
         INSERT INTO direct_messages(sender_id,recipient_id,body)
         SELECT $2,recipient.id,$3 FROM recipient
         RETURNING id,sender_id,recipient_id,body,created_at
       ), notice AS (
         INSERT INTO notifications(user_id,type,title,message,body,data)
         SELECT inserted.recipient_id,'new_message',
           'New message from '||sender.display_name,
           LEFT(inserted.body,240),LEFT(inserted.body,240),
           jsonb_build_object('username',sender.username)
         FROM inserted CROSS JOIN sender
         RETURNING id
       )
       SELECT inserted.*,sender.username AS sender_username,
              sender.display_name AS sender_display_name
       FROM inserted CROSS JOIN sender`,
      [username,req.user.id,body]
    );
    if(!saved.rows[0]){
      const peer=await query('SELECT id FROM users WHERE username=$1',[username]);
      if(!peer.rows[0])return res.status(404).json({error:'User not found.'});
      if(peer.rows[0].id===req.user.id)return res.status(400).json({error:'You cannot message yourself.'});
      return res.status(500).json({error:'Could not send message.'});
    }
    const message=saved.rows[0];
    void deliverPush(message.recipient_id,{
      title:'New message from '+message.sender_display_name,
      body:body.slice(0,180),
      url:'/?chat='+encodeURIComponent(message.sender_username),
      tag:'chat-'+message.id
    }).catch(()=>null);
    return res.status(201).json({message:{
      id:message.id,sender_id:message.sender_id,recipient_id:message.recipient_id,
      body:message.body,created_at:message.created_at
    }});
  } catch {
    return res.status(500).json({ error: 'Could not send message.' });
  }
});

router.post('/presence', requireAuth, async (req,res) => {
  try {
    await query(`INSERT INTO user_presence(user_id,last_seen_at)
      VALUES($1,NOW()) ON CONFLICT(user_id) DO UPDATE SET last_seen_at=NOW()`,[req.user.id]);
    await query('UPDATE direct_messages SET delivered_at=NOW() WHERE recipient_id=$1 AND delivered_at IS NULL',[req.user.id]);
    return res.json({ok:true});
  } catch { return res.status(500).json({error:'Could not update online status.'}); }
});

router.post('/typing/:username', requireAuth, async (req,res) => {
  try {
    const peer=await query('SELECT id FROM users WHERE lower(username)=lower($1)',[req.params.username]);
    if(!peer.rows[0])return res.status(404).json({error:'User not found.'});
    await query(`INSERT INTO user_presence(user_id,last_seen_at,typing_to_user_id,typing_updated_at)
      VALUES($1,NOW(),$2,CASE WHEN $3 THEN NOW() ELSE NULL END)
      ON CONFLICT(user_id) DO UPDATE SET last_seen_at=NOW(),
      typing_to_user_id=CASE WHEN $3 THEN $2 ELSE NULL END,
      typing_updated_at=CASE WHEN $3 THEN NOW() ELSE NULL END`,
      [req.user.id,peer.rows[0].id,Boolean(req.body?.typing)]);
    return res.json({ok:true});
  } catch { return res.status(500).json({error:'Could not update typing status.'}); }
});

router.get('/presence/:username', requireAuth, async (req,res) => {
  try {
    const peer=await query('SELECT id FROM users WHERE lower(username)=lower($1)',[req.params.username]);
    if(!peer.rows[0])return res.status(404).json({error:'User not found.'});
    const status=await query(`SELECT
      COALESCE((SELECT last_seen_at>NOW()-INTERVAL '45 seconds' FROM user_presence WHERE user_id=$1),FALSE) AS online,
      COALESCE((SELECT typing_to_user_id=$2 AND typing_updated_at>NOW()-INTERVAL '5 seconds'
        FROM user_presence WHERE user_id=$1),FALSE) AS typing`,[peer.rows[0].id,req.user.id]);
    return res.json(status.rows[0]);
  } catch { return res.status(500).json({error:'Could not load user status.'}); }
});


router.post('/calls/:username', requireAuth, async (req,res) => {
  try {
    await ensureCallSchema();
    const username=String(req.params.username||'').trim().toLowerCase();
    const callType=String(req.body?.call_type||'');
    if(!['voice','video'].includes(callType))return res.status(400).json({error:'Choose a voice or video call.'});
    const peer=await query('SELECT id,username,display_name FROM users WHERE lower(username)=lower($1)',[username]);
    if(!peer.rows[0])return res.status(404).json({error:'User not found.'});
    if(peer.rows[0].id===req.user.id)return res.status(400).json({error:'You cannot call yourself.'});
    // Clear abandoned calls after both clients have stopped heartbeating. Active clients refresh updated_at while polling.
    await query("UPDATE direct_calls SET status=CASE WHEN status='ringing' THEN 'missed' ELSE 'ended' END,ended_at=NOW(),updated_at=NOW() WHERE ((caller_id=$1 AND callee_id=$2) OR (caller_id=$2 AND callee_id=$1)) AND ((status='ringing' AND created_at<NOW()-INTERVAL '60 seconds') OR (status='accepted' AND updated_at<NOW()-INTERVAL '60 seconds'))",[req.user.id,peer.rows[0].id]);
    const active=await query("SELECT id FROM direct_calls WHERE ((caller_id=$1 AND callee_id=$2) OR (caller_id=$2 AND callee_id=$1)) AND status IN ('ringing','accepted') ORDER BY created_at DESC LIMIT 1",[req.user.id,peer.rows[0].id]);
    if(active.rows[0])return res.status(409).json({error:'There is already an active call between these users.',call_id:active.rows[0].id});
    const id=crypto.randomUUID();
    const saved=await query("INSERT INTO direct_calls(id,caller_id,callee_id,call_type) VALUES($1,$2,$3,$4) RETURNING id,caller_id,callee_id,call_type,status,created_at",[id,req.user.id,peer.rows[0].id,callType]);
    const caller=await query('SELECT username,display_name FROM users WHERE id=$1',[req.user.id]);
    const callerName=caller.rows[0]?.display_name||caller.rows[0]?.username||'A ZELOS user';
    void deliverPush(peer.rows[0].id,{title:(callType==='video'?'Incoming video call':'Incoming voice call'),body:callerName+' is calling you on ZELOS.',url:'/?chat='+encodeURIComponent(caller.rows[0]?.username||''),tag:'call-'+id,call_id:id,call_type:callType}).catch(()=>null);
    return res.status(201).json({call:saved.rows[0],peer:peer.rows[0]});
  }catch(err){console.error('ZELOS call start failed:',err?.message||err);return res.status(500).json({error:'Could not start the call.'});}
});


router.get('/calls/config', requireAuth, (_req,res) => {
  let configured=[];
  try {
    const raw=process.env.WEBRTC_ICE_SERVERS;
    if(raw)configured=JSON.parse(raw);
  } catch { return res.status(503).json({error:'WEBRTC_ICE_SERVERS must contain valid JSON.'}); }
  const defaults=[{urls:'stun:stun.l.google.com:19302'},{urls:'stun:stun1.l.google.com:19302'}];
  const iceServers=Array.isArray(configured)&&configured.length?configured:defaults;
  return res.json({ice_servers:iceServers,relay_configured:iceServers.some(server=>String(server.urls||'').startsWith('turn:')||String(server.urls||'').startsWith('turns:'))});
});

router.get('/calls/incoming', requireAuth, async (req,res) => {
  try {
    await ensureCallSchema();
    const rows=await query(`SELECT c.id,c.call_type,c.status,c.created_at,u.username,u.display_name,u.avatar_url
      FROM direct_calls c JOIN users u ON u.id=c.caller_id
      WHERE c.callee_id=$1 AND c.status='ringing' AND c.created_at>NOW()-INTERVAL '90 seconds'
      ORDER BY c.created_at DESC LIMIT 3`,[req.user.id]);
    return res.json({calls:rows.rows});
  }catch{return res.status(500).json({error:'Could not check incoming calls.'});}
});

router.get('/calls/:id', requireAuth, async (req,res) => {
  try {
    await ensureCallSchema();
    // A ringing call expires 60 seconds after it was created. Polling must not
    // extend the ring window; only accepted calls use updated_at as a heartbeat.
    await query("UPDATE direct_calls SET status='missed',ended_at=NOW(),updated_at=NOW() WHERE id=$1 AND (caller_id=$2 OR callee_id=$2) AND status='ringing' AND created_at<=NOW()-INTERVAL '60 seconds'",[req.params.id,req.user.id]);
    await query("UPDATE direct_calls SET updated_at=NOW() WHERE id=$1 AND (caller_id=$2 OR callee_id=$2) AND status='accepted'",[req.params.id,req.user.id]);
    const found=await query('SELECT * FROM direct_calls WHERE id=$1 AND (caller_id=$2 OR callee_id=$2)',[req.params.id,req.user.id]);
    if(!found.rows[0])return res.status(404).json({error:'Call not found.'});
    const call=found.rows[0];
    return res.json({call:{id:call.id,caller_id:call.caller_id,callee_id:call.callee_id,call_type:call.call_type,status:call.status,offer:call.offer,answer:call.answer,caller_ice:call.caller_ice,callee_ice:call.callee_ice,created_at:call.created_at}});
  }catch{return res.status(500).json({error:'Could not load call.'});}
});

router.patch('/calls/:id', requireAuth, async (req,res) => {
  try {
    await ensureCallSchema();
    const action=String(req.body?.action||'');
    const found=await query('SELECT * FROM direct_calls WHERE id=$1 AND (caller_id=$2 OR callee_id=$2)',[req.params.id,req.user.id]);
    const call=found.rows[0];
    if(!call)return res.status(404).json({error:'Call not found.'});
    const isCaller=call.caller_id===req.user.id;
    if(action==='accept'||action==='reject'){
      if(isCaller)return res.status(403).json({error:'Only the recipient can answer this call.'});
      if(call.status!=='ringing')return res.status(409).json({error:'This call is no longer ringing.'});
      await query('UPDATE direct_calls SET status=$1,updated_at=NOW() WHERE id=$2',[action==='accept'?'accepted':'rejected',call.id]);
    } else if(action==='offer'){
      if(!isCaller||call.status!=='ringing'||!req.body?.description)return res.status(400).json({error:'Invalid call offer.'});
      await query('UPDATE direct_calls SET offer=$1::jsonb,updated_at=NOW() WHERE id=$2',[JSON.stringify(req.body.description),call.id]);
    } else if(action==='answer'){
      if(isCaller||call.status!=='accepted'||!req.body?.description)return res.status(400).json({error:'Invalid call answer.'});
      await query('UPDATE direct_calls SET answer=$1::jsonb,updated_at=NOW() WHERE id=$2',[JSON.stringify(req.body.description),call.id]);
    } else if(action==='ice'){
      if(!req.body?.candidate)return res.status(400).json({error:'ICE candidate is required.'});
      const column=isCaller?'caller_ice':'callee_ice';
      await query(`UPDATE direct_calls SET ${column}=${column} || $1::jsonb,updated_at=NOW() WHERE id=$2`,[JSON.stringify([{id:crypto.randomUUID(),candidate:req.body.candidate}]),call.id]);
    } else if(action==='end'||action==='reject'){
      await query("UPDATE direct_calls SET status=$1,ended_at=NOW(),updated_at=NOW() WHERE id=$2 AND status IN ('ringing','accepted')",[action==='reject'?'rejected':'ended',call.id]);
    } else return res.status(400).json({error:'Unsupported call action.'});
    const updated=await query('SELECT id,status,offer,answer,caller_ice,callee_ice FROM direct_calls WHERE id=$1',[call.id]);
    return res.json({call:updated.rows[0]});
  }catch(err){console.error('ZELOS call signal failed:',err?.message||err);return res.status(500).json({error:'Could not update call.'});}
});

router.get('/streams', async (req, res) => {
  try {
    const eventId = String(req.query.event_id || '');
    if (!eventId) return res.status(400).json({ error: 'event_id is required.' });
    const rows = await query(
      `SELECT s.id, s.event_id, s.match_id, s.provider, s.stream_url, s.title, s.is_live,
              s.created_at, u.username AS streamer_username
       FROM event_streams s JOIN users u ON u.id = s.owner_id
       JOIN events e ON e.id = s.event_id
       WHERE s.event_id = $1 AND s.is_live = TRUE AND e.visibility = 'public'
       ORDER BY s.created_at DESC`,
      [eventId]
    );
    return res.json({ streams: rows.rows });
  } catch {
    return res.status(500).json({ error: 'Could not load live streams.' });
  }
});

router.post('/streams', requireAuth, async (req, res) => {
  try {
    const { event_id, match_id, provider, stream_url, title } = req.body || {};
    const allowedProviders = ['youtube', 'twitch', 'kick', 'custom'];
    const url = new URL(String(stream_url || ''));
    if (!event_id || !allowedProviders.includes(provider) || url.protocol !== 'https:') {
      return res.status(400).json({ error: 'Provide an event, supported streaming provider, and HTTPS stream URL.' });
    }
    const host = await query('SELECT host_id FROM events WHERE id = $1', [event_id]);
    if (!host.rows[0]) return res.status(404).json({ error: 'Event not found.' });
    if (host.rows[0].host_id !== req.user.id && req.user.role !== 'admin') {
      return res.status(403).json({ error: 'Only the event owner can publish its stream.' });
    }
    if (match_id) {
      const match = await query('SELECT id FROM matches WHERE id = $1 AND event_id = $2', [match_id, event_id]);
      if (!match.rows[0]) return res.status(400).json({ error: 'Match does not belong to this event.' });
    }
    const saved = await query(
      `INSERT INTO event_streams (event_id, match_id, owner_id, provider, stream_url, title)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (match_id) WHERE match_id IS NOT NULL
       DO UPDATE SET provider = EXCLUDED.provider, stream_url = EXCLUDED.stream_url,
         title = EXCLUDED.title, is_live = TRUE, updated_at = NOW()
       RETURNING id, event_id, match_id, provider, stream_url, title, is_live`,
      [event_id, match_id || null, req.user.id, provider, url.toString(), String(title || 'Live match').slice(0, 160)]
    );
    return res.status(201).json({ stream: saved.rows[0] });
  } catch (err) {
    if (err.code === '23505') return res.status(409).json({ error: 'A live stream already exists for this match.' });
    return res.status(400).json({ error: 'Could not publish stream. Check the stream URL.' });
  }
});

router.patch('/streams/:id/stop', requireAuth, async (req, res) => {
  try {
    const stopped = await query(
      `UPDATE event_streams SET is_live = FALSE, updated_at = NOW()
       WHERE id = $1 AND (owner_id = $2 OR $3 = 'admin') RETURNING id, is_live`,
      [req.params.id, req.user.id, req.user.role]
    );
    if (!stopped.rows[0]) return res.status(404).json({ error: 'Stream not found or not owned by you.' });
    return res.json({ stream: stopped.rows[0] });
  } catch {
    return res.status(500).json({ error: 'Could not stop stream.' });
  }
});


router.post('/challenges', requireAuth, async (req,res) => {
  try {
    const targetUsername=String(req.body?.username||'').trim().toLowerCase();
    const gameId=Number.parseInt(req.body?.game_id,10);
    const gameType=String(req.body?.game_type||'').trim().slice(0,120);
    const proposedAt=new Date(req.body?.proposed_at);
    const streamRequested=Boolean(req.body?.stream_requested);
    if(!targetUsername||!Number.isInteger(gameId)||!gameType||!Number.isFinite(proposedAt.getTime())||proposedAt.getTime()<=Date.now())
      return res.status(400).json({error:'Choose a player, game, game mode, and future date and time.'});
    const peer=await query('SELECT id,username,display_name FROM users WHERE lower(username)=lower($1)',[targetUsername]);
    if(!peer.rows[0])return res.status(404).json({error:'Player not found.'});
    if(peer.rows[0].id===req.user.id)return res.status(400).json({error:'You cannot challenge yourself.'});
    const game=await query("SELECT id,name FROM games WHERE id=$1 AND status='active'",[gameId]);
    if(!game.rows[0])return res.status(400).json({error:'Choose an active ZELOS game.'});
    const challenger=await query('SELECT username,display_name FROM users WHERE id=$1',[req.user.id]);
    const challenge=await withTransaction(async client=>{
      const saved=await client.query(`INSERT INTO user_challenges
        (challenger_id,challenged_id,game_id,proposed_at,stream_requested,game_type)
        VALUES($1,$2,$3,$4,$5,$6) RETURNING *`,
        [req.user.id,peer.rows[0].id,gameId,proposedAt.toISOString(),streamRequested,gameType]);
      const row=saved.rows[0];
      const title='You have been challenged';
      const body=(challenger.rows[0]?.display_name||challenger.rows[0]?.username||'A ZELOS user')+
        ' challenged you to '+game.rows[0].name+' ('+gameType+') on '+proposedAt.toLocaleString()+'.';
      await client.query(`INSERT INTO notifications(user_id,type,title,message,body,data)
        VALUES($1,'user_challenge',$2,$3,$3,$4::jsonb)`,
        [peer.rows[0].id,title,body,JSON.stringify({challenge_id:row.id,username:challenger.rows[0]?.username,game_name:game.rows[0].name,proposed_at:row.proposed_at,stream_requested:streamRequested})]);
      return row;
    });
    void deliverPush(peer.rows[0].id,{title:'You have been challenged',body:'@'+(challenger.rows[0]?.username||'user')+' challenged you to '+game.rows[0].name+' ('+gameType+').',url:'/?notifications',tag:'challenge-'+challenge.id}).catch(()=>null);
    return res.status(201).json({challenge});
  }catch(err){return res.status(500).json({error:'Could not send challenge.'});}
});

router.get('/challenges', requireAuth, async (req,res)=>{
  try{
    const rows=await query(`SELECT c.id,c.status,c.proposed_at,c.stream_requested,c.created_at,
      c.result_status,c.result_score_challenger,c.result_score_challenged,c.result_winner_id,c.result_completed_at,c.game_type,
      c.challenger_team_name,c.challenger_team_logo_url,c.challenged_team_name,c.challenged_team_logo_url,c.match_started_at,
      g.id AS game_id,g.name AS game_name,
      '/api/games/art/' || g.slug || '?type=logo&v=8' AS game_icon_asset,
      a.username AS challenger_username,a.display_name AS challenger_name,
      b.username AS challenged_username,b.display_name AS challenged_name,
      COALESCE((SELECT jsonb_agg(jsonb_build_object(
        'submitted_by',s.submitted_by,'own_score',s.own_score,'opponent_score',s.opponent_score,
        'score_challenger',s.score_challenger,'score_challenged',s.score_challenged,'created_at',s.updated_at
      ) ORDER BY s.updated_at ASC) FROM challenge_result_submissions s WHERE s.challenge_id=c.id),'[]'::jsonb) AS result_submissions
      FROM user_challenges c JOIN games g ON g.id=c.game_id
      JOIN users a ON a.id=c.challenger_id JOIN users b ON b.id=c.challenged_id
      WHERE c.challenger_id=$1 OR c.challenged_id=$1
      ORDER BY c.proposed_at DESC LIMIT 100`,[req.user.id]);
    return res.json({challenges:rows.rows});
  }catch(err){console.error('ZELOS challenge list failed:',err?.message||err);return res.status(500).json({error:'Could not load challenges.'});}
});

router.post('/challenges/:id/team-profile', requireAuth, (req,res,next)=>{
  singleImageUpload(req,res,err=>err?res.status(400).json({error:err.message}):next());
}, attachUploadHash, async (req,res)=>{
  try{
    const teamName=String(req.body?.team_name||'').trim();
    if(!teamName||teamName.length>60)return res.status(400).json({error:'Enter a team name between 1 and 60 characters.'});
    if(!req.file?.buffer)return res.status(400).json({error:'Upload one team logo image before continuing.'});
    const saved=await withTransaction(async client=>{
      const found=await client.query('SELECT * FROM user_challenges WHERE id=$1 FOR UPDATE',[req.params.id]);
      const challenge=found.rows[0];
      if(!challenge)return {error:'NOT_FOUND'};
      if(![challenge.challenger_id,challenge.challenged_id].includes(req.user.id))return {error:'FORBIDDEN'};
      if(challenge.status!=='accepted')return {error:'NOT_ACCEPTED'};
      if(challenge.match_started_at)return {error:'STARTED'};
      const logo='data:'+req.file.mimetype+';base64,'+req.file.buffer.toString('base64');
      const side=challenge.challenger_id===req.user.id?'challenger':'challenged';
      const updated=await client.query('UPDATE user_challenges SET '+side+'_team_name=$1,'+side+'_team_logo_url=$2,updated_at=NOW() WHERE id=$3 RETURNING challenger_team_name,challenger_team_logo_url,challenged_team_name,challenged_team_logo_url,match_started_at',
        [teamName,logo,challenge.id]);
      return {profile:updated.rows[0],side};
    });
    const errors={NOT_FOUND:[404,'Challenge not found.'],FORBIDDEN:[403,'Only a participant can submit their team details.'],NOT_ACCEPTED:[409,'Only accepted challenges can receive team details.'],STARTED:[409,'Team details cannot be changed after the match starts.']};
    if(saved.error){const [status,message]=errors[saved.error];return res.status(status).json({error:message});}
    return res.json({ok:true,...saved});
  }catch(err){console.error('ZELOS challenge team profile failed:',err?.message||err);return res.status(500).json({error:'Could not save your team details.'});}
});

router.post('/challenges/:id/start-match', requireAuth, async (req,res)=>{
  try{
    const result=await withTransaction(async client=>{
      const found=await client.query('SELECT * FROM user_challenges WHERE id=$1 FOR UPDATE',[req.params.id]);
      const challenge=found.rows[0];
      if(!challenge)return {error:'NOT_FOUND'};
      if(![challenge.challenger_id,challenge.challenged_id].includes(req.user.id))return {error:'FORBIDDEN'};
      if(challenge.status!=='accepted')return {error:'NOT_ACCEPTED'};
      const a=Boolean(String(challenge.challenger_team_name||'').trim()&&challenge.challenger_team_logo_url);
      const b=Boolean(String(challenge.challenged_team_name||'').trim()&&challenge.challenged_team_logo_url);
      if(!a||!b)return {error:'TEAMS_REQUIRED'};
      const updated=await client.query('UPDATE user_challenges SET match_started_at=COALESCE(match_started_at,NOW()),updated_at=NOW() WHERE id=$1 RETURNING match_started_at',[challenge.id]);
      return {started_at:updated.rows[0].match_started_at};
    });
    const errors={NOT_FOUND:[404,'Challenge not found.'],FORBIDDEN:[403,'Only a participant can start this match.'],NOT_ACCEPTED:[409,'Only accepted challenges can be started.'],TEAMS_REQUIRED:[409,'Both players must submit a team name and team logo before the match can start.']};
    if(result.error){const [status,message]=errors[result.error];return res.status(status).json({error:message});}
    return res.json({ok:true,...result});
  }catch(err){console.error('ZELOS challenge start failed:',err?.message||err);return res.status(500).json({error:'Could not start the match.'});}
});

router.post('/challenges/:id/result', requireAuth, (req,res,next)=>{
  singleImageUpload(req,res,err=>err?res.status(400).json({error:err.message}):next());
}, attachUploadHash, async (req,res)=>{
  try{
    const ownScore=Number.parseInt(req.body?.own_score,10);
    const opponentScore=Number.parseInt(req.body?.opponent_score,10);
    if(!req.file?.buffer)return res.status(400).json({error:'Upload one screenshot of the match result.'});
    if(!Number.isInteger(ownScore)||!Number.isInteger(opponentScore)||ownScore<0||opponentScore<0||ownScore>999||opponentScore>999)
      return res.status(400).json({error:'Enter valid whole-number scores from 0 to 999.'});
    const result=await withTransaction(async client=>{
      const found=await client.query('SELECT * FROM user_challenges WHERE id=$1 FOR UPDATE',[req.params.id]);
      const challenge=found.rows[0];
      if(!challenge)return {error:'NOT_FOUND'};
      if(![challenge.challenger_id,challenge.challenged_id].includes(req.user.id))return {error:'FORBIDDEN'};
      if(challenge.status!=='accepted')return {error:'NOT_ACCEPTED'};
      if(challenge.result_status==='awaiting_opponent'){
        const waiting=await client.query(`
          SELECT DISTINCT ON(submitted_by) * FROM challenge_result_submissions
          WHERE challenge_id=$1 ORDER BY submitted_by,created_at DESC
        `,[challenge.id]);
        if(waiting.rows.length===1&&Date.now()>=new Date(waiting.rows[0].created_at).getTime()+3*60*60*1000){
          const accepted=await acceptUnopposedChallengeResult(client,challenge,waiting.rows[0]);
          return {error:'AUTO_ACCEPTED',jobs:accepted?.jobs||[]};
        }
      }
      if(challenge.result_status==='completed')return {error:'COMPLETED'};
      if(!challenge.match_started_at||!challenge.challenger_team_name||!challenge.challenger_team_logo_url||!challenge.challenged_team_name||!challenge.challenged_team_logo_url)return {error:'TEAMS_REQUIRED'};
      const isChallenger=challenge.challenger_id===req.user.id;
      const scoreChallenger=isChallenger?ownScore:opponentScore;
      const scoreChallenged=isChallenger?opponentScore:ownScore;
      const imageDataUrl='data:'+req.file.mimetype+';base64,'+req.file.buffer.toString('base64');
      const previous=await client.query('SELECT * FROM challenge_result_submissions WHERE challenge_id=$1 AND submitted_by=$2 FOR UPDATE',[challenge.id,req.user.id]);
      await client.query(`INSERT INTO challenge_result_submissions
        (challenge_id,submitted_by,own_score,opponent_score,score_challenger,score_challenged,screenshot_data_url,screenshot_hash)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8)
        ON CONFLICT(challenge_id,submitted_by) DO UPDATE SET
          own_score=EXCLUDED.own_score,opponent_score=EXCLUDED.opponent_score,
          score_challenger=EXCLUDED.score_challenger,score_challenged=EXCLUDED.score_challenged,
          screenshot_data_url=EXCLUDED.screenshot_data_url,screenshot_hash=EXCLUDED.screenshot_hash,updated_at=NOW()
      `,[challenge.id,req.user.id,ownScore,opponentScore,scoreChallenger,scoreChallenged,imageDataUrl,req.fileHash]);
      const submissions=await client.query('SELECT * FROM challenge_result_submissions WHERE challenge_id=$1 ORDER BY updated_at DESC',[challenge.id]);
      const byPlayer=new Map(submissions.rows.map(row=>[row.submitted_by,row]));
      const a=byPlayer.get(challenge.challenger_id),b=byPlayer.get(challenge.challenged_id);
      const both=Boolean(a&&b);
      const aligned=both&&Number(a.score_challenger)===Number(b.score_challenger)&&Number(a.score_challenged)===Number(b.score_challenged);
      const nextStatus=aligned?'completed':both?'disputed':'awaiting_opponent';
      const winnerId=aligned?(Number(a.score_challenger)>Number(a.score_challenged)?challenge.challenger_id:Number(a.score_challenged)>Number(a.score_challenger)?challenge.challenged_id:null):null;
      const scoreA=aligned?Number(a.score_challenger):null;
      const scoreB=aligned?Number(a.score_challenged):null;
      await client.query(`UPDATE user_challenges SET result_status=$1,result_score_challenger=$2,
        result_score_challenged=$3,result_winner_id=$4,result_completed_at=CASE WHEN $6::boolean THEN NOW() ELSE NULL END,
        updated_at=NOW() WHERE id=$5`,[nextStatus,scoreA,scoreB,winnerId,challenge.id,aligned]);
      await client.query(`INSERT INTO challenge_result_audit(challenge_id,actor_id,action,previous_state,new_state,reason)
        VALUES($1,$2,$3,$4::jsonb,$5::jsonb,$6)`,[
        challenge.id,req.user.id,previous.rows[0]?'result_corrected':'result_submitted',
        JSON.stringify({result_status:challenge.result_status}),
        JSON.stringify({result_status:nextStatus,score_challenger:scoreA,score_challenged:scoreB,
          submissions:submissions.rows.map(row=>({submitted_by:row.submitted_by,own_score:row.own_score,opponent_score:row.opponent_score}))}),
        aligned?'Both users submitted mirrored scores.':both?'Submitted scores do not align; result suspended.':'Waiting for the other user to submit.'
      ]);
      let jobs=[];
      if(aligned) {
        jobs=await recordConfirmedChallengeOutcome(client,challenge,scoreA,scoreB,winnerId);
      } else {
        for(const userId of [challenge.challenger_id,challenge.challenged_id]){
          const title=both?'Challenge result suspended — scores differ':'Challenge result submitted';
          const body=both
            ?'The submitted scorelines do not match. The result is suspended; no win, loss or reward has been recorded.'
            :'Your opponent must also submit their score and screenshot before the result can be confirmed.';
          await client.query(`INSERT INTO notifications(user_id,type,title,message,body,data)
            VALUES($1,'challenge_result',$2,$3,$3,$4::jsonb)`,
            [userId,title,body,JSON.stringify({challenge_id:challenge.id,result_status:nextStatus})]);
          jobs.push({userId,payload:{title,body,url:'/?scheduled-games',tag:'challenge-result-'+challenge.id}});
        }
      }
      return {challenge_id:challenge.id,result_status:nextStatus,score_challenger:scoreA,
        score_challenged:scoreB,winner_id:winnerId,submissions:submissions.rows.map(row=>({
          submitted_by:row.submitted_by,own_score:row.own_score,opponent_score:row.opponent_score,
          screenshot_hash:row.screenshot_hash,updated_at:row.updated_at
        })),jobs};
    });
    const map={NOT_FOUND:[404,'Challenge not found.'],FORBIDDEN:[403,'Only the two users in this challenge may submit its result.'],
      NOT_ACCEPTED:[409,'Only an accepted challenge can receive a result.'],TEAMS_REQUIRED:[409,'Both players must submit their team name and logo and start the match before submitting a result.'],COMPLETED:[409,'This challenge result has already been confirmed.'],AUTO_ACCEPTED:[409,'The three-hour response window has ended. The first submitted score has been accepted and recorded.']};
    if(result.error){
      if(result.jobs?.length)await Promise.all(result.jobs.map(job=>deliverPush(job.userId,job.payload).catch(()=>null)));
      const [status,message]=map[result.error];
      return res.status(status).json({error:message});
    }
    await Promise.all(result.jobs.map(job=>deliverPush(job.userId,job.payload).catch(()=>null)));
    return res.status(201).json({...result,jobs:undefined});
  }catch(err){console.error('ZELOS challenge result submission failed:',err?.message||err);return res.status(500).json({error:'Could not save the challenge result.'});}
});

router.patch('/challenges/:id/respond', requireAuth, async (req,res)=>{
  try{
    const decision=String(req.body?.decision||'');
    if(!['accepted','declined'].includes(decision))return res.status(400).json({error:'Choose accept or decline.'});
    const result=await withTransaction(async client=>{
      const found=await client.query('SELECT * FROM user_challenges WHERE id=$1 FOR UPDATE',[req.params.id]);
      const challenge=found.rows[0];
      if(!challenge)return {error:'NOT_FOUND'};
      if(challenge.challenged_id!==req.user.id)return {error:'FORBIDDEN'};
      if(challenge.status!=='pending')return {error:'ALREADY_RESPONDED'};
      const updated=await client.query(`UPDATE user_challenges SET status=$1,responded_at=NOW(),updated_at=NOW()
        WHERE id=$2 RETURNING *`,[decision,challenge.id]);
      const recipient=challenge.challenger_id;
      const noticeTitle=decision==='accepted'?'Your challenge was accepted':'Your challenge was declined';
      const body=decision==='accepted'?'Your challenge has been accepted and is scheduled for '+new Date(challenge.proposed_at).toLocaleString()+'.':'Your challenge invitation was declined.';
      await client.query(`INSERT INTO notifications(user_id,type,title,message,body,data)
        VALUES($1,'challenge_response',$2,$3,$3,$4::jsonb)`,
        [recipient,noticeTitle,body,JSON.stringify({challenge_id:challenge.id,status:decision})]);
      return {challenge:updated.rows[0],recipient,noticeTitle,body};
    });
    const errors={NOT_FOUND:[404,'Challenge not found.'],FORBIDDEN:[403,'Only the challenged user can respond.'],ALREADY_RESPONDED:[409,'This challenge has already been answered.']};
    if(result.error){const [status,message]=errors[result.error];return res.status(status).json({error:message});}
    void deliverPush(result.recipient,{title:result.noticeTitle,body:result.body,url:'/?notifications',tag:'challenge-response-'+req.params.id}).catch(()=>null);
    return res.json({challenge:result.challenge});
  }catch{return res.status(500).json({error:'Could not respond to challenge.'});}
});

export default router;
