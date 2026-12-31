import express from 'express';
import { query, withTransaction } from '../config/db.js';
import { requireAuth } from '../middleware/auth.js';
import { deliverPush } from '../lib/notifications.js';

const router = express.Router();

router.get('/leaderboards', async (req, res) => {
  try {
    const gameId = req.query.game_id ? Number.parseInt(req.query.game_id, 10) : null;
    const limit = Math.min(Math.max(Number.parseInt(req.query.limit, 10) || 50000, 1), 50000);
    if (req.query.game_id && !Number.isInteger(gameId)) {
      return res.status(400).json({ error: 'Invalid game_id.' });
    }
    const params = gameId ? [gameId, limit] : [limit];
    const where = gameId ? 'WHERE ps.game_id = $1' : 'WHERE ps.game_id IS NOT NULL';
    const limitParam = gameId ? '$2' : '$1';
    const rows = await query(
      `SELECT u.id, u.username, u.display_name, u.avatar_url,
              g.id AS game_id, g.name AS game_name,
              SUM(ps.wins)::int AS wins, SUM(ps.losses)::int AS losses,
              SUM(ps.draws)::int AS draws, SUM(ps.points)::int AS points,
              ROUND(AVG(ps.elo_rating))::int AS elo_rating
       FROM player_stats ps
       JOIN users u ON u.id = ps.user_id
       LEFT JOIN games g ON g.id = ps.game_id
       ${where}
       GROUP BY u.id, u.username, u.display_name, u.avatar_url, g.id, g.name
       ORDER BY points DESC, elo_rating DESC, wins DESC
       LIMIT ${limitParam}`,
      params
    );
    const overall = await query(
      `SELECT u.id, u.username, u.display_name, u.avatar_url,
              SUM(ps.wins)::int AS wins, SUM(ps.losses)::int AS losses,
              SUM(ps.draws)::int AS draws, SUM(ps.points)::int AS points,
              ROUND(AVG(ps.elo_rating))::int AS elo_rating
       FROM player_stats ps JOIN users u ON u.id = ps.user_id
       GROUP BY u.id, u.username, u.display_name, u.avatar_url
       ORDER BY points DESC, elo_rating DESC, wins DESC LIMIT $1`,
      [limit]
    );
    return res.json({ leaderboard: rows.rows, overall: overall.rows });
  } catch (err) {
    return res.status(500).json({ error: 'Could not load leaderboards.' });
  }
});

router.get('/messages', requireAuth, async (req,res) => {
  try {
    const rows = await query(
      `SELECT peer.id, peer.username, peer.display_name, latest.body AS last_message, latest.created_at,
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
    const peer = await query('SELECT id, username, display_name, avatar_url FROM users WHERE username = $1', [username]);
    if (!peer.rows[0]) return res.status(404).json({ error: 'User not found.' });
    const [rows] = await Promise.all([
      query(
        `SELECT id, sender_id, recipient_id, body, delivered_at, read_at, created_at
         FROM direct_messages
         WHERE (sender_id = $1 AND recipient_id = $2) OR (sender_id = $2 AND recipient_id = $1)
         ORDER BY created_at ASC LIMIT 200`,
        [req.user.id, peer.rows[0].id]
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
    const messages=rows.rows.map(message=>message.sender_id===peer.rows[0].id&&!message.read_at?{...message,read_at:openedAt}:message);
    return res.json({ peer: peer.rows[0], messages });
  } catch {
    return res.status(500).json({ error: 'Could not load messages.' });
  }
});

router.post('/messages/:username', requireAuth, async (req, res) => {
  try {
    const username = String(req.params.username || '').trim().toLowerCase();
    const body = String(req.body?.body || '').trim();
    if (!body || body.length > 4000) return res.status(400).json({ error: 'Message must be between 1 and 4000 characters.' });
    const peer = await query('SELECT id FROM users WHERE username = $1', [username]);
    if (!peer.rows[0]) return res.status(404).json({ error: 'User not found.' });
    if (peer.rows[0].id === req.user.id) return res.status(400).json({ error: 'You cannot message yourself.' });
    const saved = await query(
      'INSERT INTO direct_messages (sender_id, recipient_id, body) VALUES ($1, $2, $3) RETURNING id, sender_id, recipient_id, body, created_at',
      [req.user.id, peer.rows[0].id, body]
    );
    const sender = await query('SELECT username, display_name FROM users WHERE id=$1',[req.user.id]);
    const senderName = sender.rows[0]?.display_name || sender.rows[0]?.username || 'A ZELOS user';
    await query(
      `INSERT INTO notifications (user_id,type,title,message,body,data)
       VALUES ($1,'new_message',$2,$3,$3,$4::jsonb)`,
      [peer.rows[0].id,'New message from '+senderName,body.slice(0,240),JSON.stringify({username:sender.rows[0]?.username || username})]
    );
    // Push delivery is best-effort and must not hold the sender's chat response open.
    void deliverPush(peer.rows[0].id,{
      title:'New message from '+senderName,
      body:body.slice(0,180),
      url:'/?chat='+encodeURIComponent(sender.rows[0]?.username || username),
      tag:'chat-'+req.user.id
    }).catch(()=>null);
    return res.status(201).json({ message: saved.rows[0] });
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
    const proposedAt=new Date(req.body?.proposed_at);
    const streamRequested=Boolean(req.body?.stream_requested);
    if(!targetUsername||!Number.isInteger(gameId)||!Number.isFinite(proposedAt.getTime())||proposedAt.getTime()<=Date.now())
      return res.status(400).json({error:'Choose a player, game, and future date and time.'});
    const peer=await query('SELECT id,username,display_name FROM users WHERE lower(username)=lower($1)',[targetUsername]);
    if(!peer.rows[0])return res.status(404).json({error:'Player not found.'});
    if(peer.rows[0].id===req.user.id)return res.status(400).json({error:'You cannot challenge yourself.'});
    const game=await query("SELECT id,name FROM games WHERE id=$1 AND status='active'",[gameId]);
    if(!game.rows[0])return res.status(400).json({error:'Choose an active ZELOS game.'});
    const challenger=await query('SELECT username,display_name FROM users WHERE id=$1',[req.user.id]);
    const challenge=await withTransaction(async client=>{
      const saved=await client.query(`INSERT INTO user_challenges
        (challenger_id,challenged_id,game_id,proposed_at,stream_requested)
        VALUES($1,$2,$3,$4,$5) RETURNING *`,
        [req.user.id,peer.rows[0].id,gameId,proposedAt.toISOString(),streamRequested]);
      const row=saved.rows[0];
      const title='You have been challenged';
      const body=(challenger.rows[0]?.display_name||challenger.rows[0]?.username||'A ZELOS user')+
        ' challenged you to '+game.rows[0].name+' on '+proposedAt.toLocaleString()+'.';
      await client.query(`INSERT INTO notifications(user_id,type,title,message,body,data)
        VALUES($1,'user_challenge',$2,$3,$3,$4::jsonb)`,
        [peer.rows[0].id,title,body,JSON.stringify({challenge_id:row.id,username:challenger.rows[0]?.username,game_name:game.rows[0].name,proposed_at:row.proposed_at,stream_requested:streamRequested})]);
      return row;
    });
    void deliverPush(peer.rows[0].id,{title:'You have been challenged',body:'@'+(challenger.rows[0]?.username||'user')+' challenged you to '+game.rows[0].name+'.',url:'/?notifications',tag:'challenge-'+challenge.id}).catch(()=>null);
    return res.status(201).json({challenge});
  }catch(err){return res.status(500).json({error:'Could not send challenge.'});}
});

router.get('/challenges', requireAuth, async (req,res)=>{
  try{
    const rows=await query(`SELECT c.id,c.status,c.proposed_at,c.stream_requested,c.created_at,
      g.id AS game_id,g.name AS game_name,
      a.username AS challenger_username,a.display_name AS challenger_name,
      b.username AS challenged_username,b.display_name AS challenged_name
      FROM user_challenges c JOIN games g ON g.id=c.game_id
      JOIN users a ON a.id=c.challenger_id JOIN users b ON b.id=c.challenged_id
      WHERE c.challenger_id=$1 OR c.challenged_id=$1
      ORDER BY c.proposed_at DESC LIMIT 100`,[req.user.id]);
    return res.json({challenges:rows.rows});
  }catch{return res.status(500).json({error:'Could not load challenges.'});}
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
      if(decision==='accepted'&&new Date(challenge.proposed_at).getTime()<=Date.now())return {error:'TIME_PASSED'};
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
    const errors={NOT_FOUND:[404,'Challenge not found.'],FORBIDDEN:[403,'Only the challenged user can respond.'],ALREADY_RESPONDED:[409,'This challenge has already been answered.'],TIME_PASSED:[409,'The proposed challenge time has passed.']};
    if(result.error){const [status,message]=errors[result.error];return res.status(status).json({error:message});}
    void deliverPush(result.recipient,{title:result.noticeTitle,body:result.body,url:'/?notifications',tag:'challenge-response-'+req.params.id}).catch(()=>null);
    return res.json({challenge:result.challenge});
  }catch{return res.status(500).json({error:'Could not respond to challenge.'});}
});

export default router;
