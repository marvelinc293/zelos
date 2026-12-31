import express from 'express';
import { query, withTransaction } from '../config/db.js';
import { requireAuth } from '../middleware/auth.js';
import { attachUploadHash, singleImageUpload } from '../middleware/upload.js';
import { computeFileHash, runDeterministicChecks, verifyMatchScreenshotWithHelium } from '../lib/aiReferee.js';
import { computeNextPenalty, normalizePlayerScore, resolveMatchByDeadline } from '../lib/matchService.js';
import { createNotification, deliverPush } from '../lib/notifications.js';

const router = express.Router();


const opponentIdForReview = (match, userId) => match.player_a_id === userId ? match.player_b_id : match.player_a_id;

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

async function applyConfirmedMatchOutcome(matchId) {
  const outcome = await withTransaction(async client => {
    const found = await client.query(
      `SELECT m.*, e.title AS event_title, e.event_type, e.host_id, g.default_match_format
       FROM matches m JOIN events e ON e.id=m.event_id JOIN games g ON g.id=e.game_id
       WHERE m.id=$1 FOR UPDATE OF m`, [matchId]);
    const match=found.rows[0];
    if(!match || !['completed','draw'].includes(match.status)) return null;
    const participants=await client.query(
      `SELECT er.user_id,er.team_name,er.team_logo_url,u.username,u.display_name
       FROM event_registrations er JOIN users u ON u.id=er.user_id
       WHERE er.event_id=$1 AND er.user_id=ANY($2::uuid[])`,
      [match.event_id,[match.player_a_id,match.player_b_id].filter(Boolean)]);
    const byId=new Map(participants.rows.map(p=>[p.user_id,p]));
    for (const userId of [match.player_a_id, match.player_b_id].filter(Boolean)) {
      await recordCompletedGameReward(client, userId, 'event_match', match.id);
    }
    const winner=match.winner_id?byId.get(match.winner_id):null;
    const loserId=match.winner_id?(match.winner_id===match.player_a_id?match.player_b_id:match.player_a_id):null;
    const format=String(match.default_match_format||'').toLowerCase();
    const knockout=match.event_type!=='league'&&!/(round.?robin|league|swiss|cumulative|points|battle.?royale|double.?elim)/i.test(format);
    let advanced=false;
    if(knockout&&match.status==='completed'&&match.winner_id&&match.round_number) {
      const next=await client.query(
        `SELECT id FROM matches WHERE event_id=$1 AND round_number=$2 AND match_order=$3 FOR UPDATE`,
        [match.event_id,Number(match.round_number)+1,Math.ceil(Number(match.match_order)/2)]);
      if(next.rows[0]) {
        const slotResult=Number(match.match_order)%2===1
          ? await client.query(`UPDATE matches SET player_a_id=$1 WHERE id=$2 AND (player_a_id IS NULL OR player_a_id=$1) RETURNING id`,[match.winner_id,next.rows[0].id])
          : await client.query(`UPDATE matches SET player_b_id=$1 WHERE id=$2 AND (player_b_id IS NULL OR player_b_id=$1) RETURNING id`,[match.winner_id,next.rows[0].id]);
        advanced=slotResult.rowCount>0;
      }
    }
    const recipients=await client.query(
      `SELECT user_id FROM event_registrations WHERE event_id=$1 AND status='registered'
       UNION SELECT user_id FROM event_spectators WHERE event_id=$1
       UNION SELECT user_id FROM match_spectators WHERE match_id=$2
       UNION SELECT $3::uuid`,[match.event_id,match.id,match.host_id]);
    const loser=loserId?byId.get(loserId):null;
    const winnerName=winner?.team_name||winner?.display_name||winner?.username||'Winner';
    const loserName=loser?.team_name||loser?.display_name||loser?.username||'Opponent';
    const score=String(match.score_a)+'–'+String(match.score_b);
    const body=match.status==='draw'?match.event_title+': '+score+' draw confirmed.':
      match.event_title+': '+winnerName+' defeated '+loserName+' ('+score+').'+(advanced?' Winner advanced to the next round.':'');
    const jobs=[];
    for(const row of recipients.rows) {
      const notice=await createNotification(client,row.user_id,{
        type:'match_result_confirmed',title:'Confirmed match result',body,
        data:{event_id:match.event_id,match_id:match.id,round_number:match.round_number,
          score_a:match.score_a,score_b:match.score_b,winner_id:match.winner_id,
          eliminated_user_id:loserId,advanced},
        dedupeKey:'match-result:'+match.id});
      if(notice) jobs.push({userId:row.user_id,payload:{title:notice.title,body:notice.body,
        url:'/?event='+match.event_id,tag:'match-result-'+match.id}});
    }
    return {jobs};
  });
  if(outcome?.jobs?.length) await Promise.all(outcome.jobs.map(job=>deliverPush(job.userId,job.payload).catch(()=>null)));
  return outcome;
}

router.get('/:id', async (req, res) => {
  try {
    const matchRes = await query('SELECT * FROM matches WHERE id = $1', [req.params.id]);
    const match = matchRes.rows[0];
    if (!match) {
      return res.status(404).json({ error: 'Match not found.' });
    }

    const subsRes = await query(
      `SELECT id, match_id, submitted_by, claimed_score_a, claimed_score_b,
              screenshot_url, screenshot_hash, ai_status, ai_confidence, ai_raw_json, created_at
       FROM match_submissions WHERE match_id = $1 ORDER BY created_at ASC`,
      [match.id]
    );

    return res.json({ match, submissions: subsRes.rows });
  } catch (err) {
    return res.status(500).json({ error: 'Failed to load match.', detail: err.message });
  }
});

export async function processMatchResultDeadlines() {
  const due = await query(`
    SELECT m.id
    FROM matches m
    WHERE m.status = 'awaiting_verification'
      AND m.submission_deadline IS NOT NULL
      AND NOW() >= m.submission_deadline + INTERVAL '5 minutes'
    ORDER BY m.submission_deadline ASC
    LIMIT 100
  `);
  let resolved = 0;
  for (const item of due.rows) {
    const result = await withTransaction(async client => {
      const found = await client.query('SELECT * FROM matches WHERE id=$1 FOR UPDATE',[item.id]);
      const match = found.rows[0];
      if (!match || match.status !== 'awaiting_verification' || !match.submission_deadline ||
          Date.now() < new Date(match.submission_deadline).getTime() + 5 * 60 * 1000) return null;
      const submissions = await client.query(`
        SELECT DISTINCT ON (submitted_by) submitted_by,claimed_score_a,claimed_score_b,created_at
        FROM match_submissions WHERE match_id=$1
        ORDER BY submitted_by,created_at DESC
      `,[match.id]);
      if (submissions.rows.length !== 1) return null;
      const first = submissions.rows[0];
      const scoreA = Number(first.claimed_score_a), scoreB = Number(first.claimed_score_b);
      const winnerId = scoreA > scoreB ? match.player_a_id : scoreB > scoreA ? match.player_b_id : null;
      const status = winnerId ? 'completed' : 'draw';
      const updated = await client.query(`
        UPDATE matches SET status=$1,score_a=$2,score_b=$3,winner_id=$4,resolved_at=NOW()
        WHERE id=$5 AND status='awaiting_verification' RETURNING id,status
      `,[status,scoreA,scoreB,winnerId,match.id]);
      if (!updated.rows[0]) return null;
      await client.query(`
        INSERT INTO match_audit_log(match_id,actor_id,action,previous_state,new_state,reason)
        VALUES($1,$2,'unopposed_result_auto_accepted',$3::jsonb,$4::jsonb,$5)
      `,[match.id,first.submitted_by,
        JSON.stringify({status:match.status}),
        JSON.stringify({status,score_a:scoreA,score_b:scoreB,winner_id:winnerId}),
        'Opponent did not submit a mirrored result within five minutes after the next round began; the first submitted result was accepted.']);
      return updated.rows[0];
    });
    if (result) {
      await applyConfirmedMatchOutcome(result.id);
      resolved++;
    }
  }
  return {resolved};
}

router.post(
  '/:id/submit',
  requireAuth,
  (req,res,next)=>singleImageUpload(req,res,err=>err?res.status(400).json({error:err.message}):next()),
  attachUploadHash,
  async (req,res)=>{
    try{
      if(!req.file?.buffer)return res.status(400).json({error:'Upload one screenshot of the match result.'});
      const ownScore=Number.parseInt(req.body?.own_score,10);
      const opponentScore=Number.parseInt(req.body?.opponent_score,10);
      if(!Number.isInteger(ownScore)||!Number.isInteger(opponentScore)||ownScore<0||opponentScore<0||ownScore>999||opponentScore>999)
        return res.status(400).json({error:'Enter valid whole-number scores from 0 to 999.'});
      const saved=await withTransaction(async client=>{
        const found=await client.query(
          `SELECT m.*,e.title AS event_title,e.event_type,e.host_id
           FROM matches m JOIN events e ON e.id=m.event_id
           WHERE m.id=$1 FOR UPDATE OF m`,[req.params.id]);
        const match=found.rows[0];
        if(!match)return {error:'NOT_FOUND'};
        if(![match.player_a_id,match.player_b_id].includes(req.user.id))
          return {error:'FORBIDDEN'};
        if(['completed','draw'].includes(match.status))return {error:'COMPLETED'};
        const priorSubmissions = await client.query(`
          SELECT DISTINCT ON (submitted_by) submitted_by,created_at
          FROM match_submissions WHERE match_id=$1
          ORDER BY submitted_by,created_at DESC
        `,[match.id]);
        const submittedBy = new Set(priorSubmissions.rows.map(row=>row.submitted_by));
        const userAlreadySubmitted = submittedBy.has(req.user.id);
        const opponentAlreadySubmitted = priorSubmissions.rows.some(row=>row.submitted_by!==req.user.id);
        if(match.submission_deadline){
          const deadlineMs=new Date(match.submission_deadline).getTime();
          const nowMs=Date.now();
          if(nowMs>deadlineMs && (!opponentAlreadySubmitted || userAlreadySubmitted))
            return {error:'DEADLINE'};
          if(nowMs>deadlineMs+5*60*1000)
            return {error:'GRACE_EXPIRED'};
        }
        // Store every submission in canonical Player A / Player B order.
        // Player B's own score is Player A's opponent score and vice versa.
        const {scoreA,scoreB}=normalizePlayerScore({
          userId:req.user.id,playerAId:match.player_a_id,ownScore,opponentScore
        });
        const screenshotDataUrl='data:'+req.file.mimetype+';base64,'+req.file.buffer.toString('base64');
        const inserted=await client.query(
          `INSERT INTO match_submissions(match_id,submitted_by,claimed_score_a,claimed_score_b,
            screenshot_url,screenshot_hash,ai_status,ai_confidence,ai_raw_json)
           VALUES($1,$2,$3,$4,$5,$6,'needs_review',0,$7::jsonb) RETURNING *`,
          [match.id,req.user.id,scoreA,scoreB,screenshotDataUrl,req.fileHash,
            JSON.stringify({status:'dual_player_score_check',note:'Both players must submit mirrored scores. AI review is informational and does not override a score disagreement.'})]);
        const latest=await client.query(
          `SELECT DISTINCT ON(submitted_by) submitted_by,claimed_score_a,claimed_score_b,screenshot_hash,created_at
           FROM match_submissions WHERE match_id=$1
           ORDER BY submitted_by,created_at DESC`,[match.id]);
        const byPlayer=new Map(latest.rows.map(row=>[row.submitted_by,row]));
        const a=byPlayer.get(match.player_a_id),b=byPlayer.get(match.player_b_id);
        const both=Boolean(a&&b);
        const aligned=both&&Number(a.claimed_score_a)===Number(b.claimed_score_a)&&Number(a.claimed_score_b)===Number(b.claimed_score_b);
        const nextStatus=aligned?(Number(a.claimed_score_a)===Number(a.claimed_score_b)?'draw':'completed'):both?'disputed':'awaiting_verification';
        const finalA=aligned?Number(a.claimed_score_a):null;
        const finalB=aligned?Number(a.claimed_score_b):null;
        const winner=nextStatus==='completed'?(finalA>finalB?match.player_a_id:match.player_b_id):null;
        const updated=await client.query(
          `UPDATE matches SET status=$1,score_a=$2,score_b=$3,winner_id=$4,
             resolved_at=CASE WHEN $5 THEN NOW() ELSE NULL END
           WHERE id=$6 RETURNING *`,
          [nextStatus,finalA,finalB,winner,['completed','draw'].includes(nextStatus),match.id]);
        await client.query(
          `INSERT INTO match_audit_log(match_id,actor_id,action,previous_state,new_state,reason)
           VALUES($1,$2,'result_submitted',$3::jsonb,$4::jsonb,$5)`,
          [match.id,req.user.id,JSON.stringify({status:match.status}),
            JSON.stringify({status:nextStatus,score_a:finalA,score_b:finalB,winner_id:winner,
              submissions:latest.rows.map(row=>({submitted_by:row.submitted_by,score_a:row.claimed_score_a,score_b:row.claimed_score_b}))}),
            aligned?'Both participants submitted mirrored scorelines.':both?'Score submissions differ; match suspended pending correction.':'Waiting for the opposing participant to submit.']);
        return {match:updated.rows[0],submission:inserted.rows[0],status:nextStatus,
          submissions:latest.rows.map(row=>({submitted_by:row.submitted_by,score_a:row.claimed_score_a,score_b:row.claimed_score_b,created_at:row.created_at})),
          playerIds:[match.player_a_id,match.player_b_id],eventId:match.event_id,eventTitle:match.event_title};
      });
      const errors={NOT_FOUND:[404,'Match not found.'],FORBIDDEN:[403,'Only the two players in this match can submit its result.'],
        COMPLETED:[409,'This match result has already been confirmed.'],DEADLINE:[409,'The initial round result deadline has passed. Only the opponent may submit during the five-minute confirmation window.'],GRACE_EXPIRED:[409,'The five-minute opponent confirmation window has ended. The first submitted result is being accepted.']};
      if(saved.error){const [status,message]=errors[saved.error];return res.status(status).json({error:message});}
      const title=saved.status==='completed'||saved.status==='draw'?'Match result confirmed':
        saved.status==='disputed'?'Match result suspended — scores differ':'Match result submitted';
      const body=saved.status==='completed'||saved.status==='draw'
        ?'Both players submitted matching mirrored scores. The result is confirmed.'
        :saved.status==='disputed'
          ?'The submitted scores do not align. This match is suspended and no winner has been recorded. Compare both submissions and correct your score before the round deadline.'
          :'Your opponent must also submit their score and screenshot before the result can be confirmed.';
      const jobs=[];
      for(const userId of saved.playerIds){
        const notice=await query(
          `INSERT INTO notifications(user_id,type,title,message,body,data)
           VALUES($1,'match_result',$2,$3,$3,$4::jsonb) RETURNING id`,
          [userId,title,body,JSON.stringify({match_id:saved.match.id,event_id:saved.eventId,result_status:saved.status,submissions:saved.submissions})]);
        if(notice.rows[0])jobs.push(deliverPush(userId,{title,body,url:'/?event='+saved.eventId,tag:'match-result-'+saved.match.id}).catch(()=>null));
      }
      if(['completed','draw'].includes(saved.status))await applyConfirmedMatchOutcome(saved.match.id);
      await Promise.all(jobs);
      return res.status(201).json({match:saved.match,submission:saved.submission,result_status:saved.status,submissions:saved.submissions});
    }catch(err){
      console.error('ZELOS match result submission failed:',{matchId:req.params.id,userId:req.user?.id,code:err.code||null,message:err.message});
      return res.status(500).json({error:'Match result submission failed. Please try again.'});
    }
  }
);

router.post('/:id/resolve-deadline', requireAuth, async (req, res) => {
  try {
    const out = await withTransaction(async (client) => {
      const mRes = await client.query('SELECT * FROM matches WHERE id = $1 FOR UPDATE', [req.params.id]);
      const m = mRes.rows[0];
      if (!m) throw new Error('NOT_FOUND');
      if (['completed','draw','disputed'].includes(m.status)) return { match:m, alreadyResolved:true };
      const access = await client.query(
        `SELECT e.host_id FROM events e WHERE e.id=$1`, [m.event_id]
      );
      if (req.user.id !== m.player_a_id && req.user.id !== m.player_b_id && req.user.id !== access.rows[0]?.host_id) {
        throw new Error('FORBIDDEN');
      }

      const subs = await client.query(
        `SELECT DISTINCT ON (submitted_by) * FROM match_submissions
         WHERE match_id=$1 ORDER BY submitted_by,created_at DESC`,[m.id]);
      const subA = subs.rows.find((s) => s.submitted_by === m.player_a_id) || null;
      const subB = subs.rows.find((s) => s.submitted_by === m.player_b_id) || null;

      const resolved = resolveMatchByDeadline({
        submissionA: subA,
        submissionB: subB,
        playerAId: m.player_a_id,
        playerBId: m.player_b_id,
        deadline: m.submission_deadline,
      });

      for (const nonSubmitterId of resolved.nonSubmitters) {
        const uRes = await client.query('SELECT penalty_level FROM users WHERE id = $1 FOR UPDATE', [nonSubmitterId]);
        const pen = computeNextPenalty(uRes.rows[0]?.penalty_level ?? 0);
        await client.query(
          `UPDATE users SET penalty_level = $1, suspended_until = $2, updated_at = NOW() WHERE id = $3`,
          [pen.nextPenaltyLevel, pen.suspendedUntil, nonSubmitterId]
        );
        await client.query(
          `INSERT INTO penalties (user_id, match_id, level, reason, expires_at)
           VALUES ($1, $2, $3, $4, $5)`,
          [nonSubmitterId, m.id, pen.level, pen.reason, pen.expiresAt]
        );
      }

      const upd = await client.query(
        `UPDATE matches
         SET status = $1, score_a = $2, score_b = $3, winner_id = $4, resolved_at = NOW()
         WHERE id = $5 RETURNING *`,
        [resolved.status, resolved.score_a, resolved.score_b, resolved.winner_id, m.id]
      );

      await client.query(
        `INSERT INTO match_audit_log (match_id, actor_id, action, previous_state, new_state, reason)
         VALUES ($1, $2, 'deadline_resolution', $3::jsonb, $4::jsonb, 'Automated deadline and penalty evaluation')`,
        [
          m.id,
          req.user.id,
          JSON.stringify({ status: m.status }),
          JSON.stringify({ status: resolved.status, winner_id: resolved.winner_id }),
        ]
      );

      return upd.rows[0];
    });

    if (out.alreadyResolved) return res.json({ match:out.match, already_resolved:true });
    if (['completed','draw'].includes(out.status)) await applyConfirmedMatchOutcome(out.id);
    return res.json({ match: out });
  } catch (err) {
    if (err.message === 'NOT_FOUND') {
      return res.status(404).json({ error: 'Match not found.' });
    }
    if (err.message === 'FORBIDDEN') return res.status(403).json({ error:'Only a match participant or tournament host can resolve this round.' });
    return res.status(500).json({ error: 'Deadline resolution failed.', detail: err.message });
  }
});


router.get('/:id/spectate-status', requireAuth, async (req,res) => {
  try {
    const found=await query(`SELECT m.id,m.status,
      EXISTS(SELECT 1 FROM match_spectators ms WHERE ms.match_id=m.id AND ms.user_id=$2) AS is_spectating,
      (SELECT COUNT(*)::int FROM match_spectators ms2 WHERE ms2.match_id=m.id) AS spectator_count
      FROM matches m WHERE m.id=$1`,[req.params.id,req.user.id]);
    if(!found.rows[0]) return res.status(404).json({error:'Match not found.'});
    return res.json({is_spectating:found.rows[0].is_spectating,spectator_count:found.rows[0].spectator_count,status:found.rows[0].status});
  } catch(err) { return res.status(500).json({error:'Could not load match spectator status.'}); }
});
router.post('/:id/spectate', requireAuth, async (req,res) => {
  try {
    const result=await withTransaction(async client=>{
      const found=await client.query(`SELECT m.id,m.event_id,m.status,e.visibility FROM matches m
        JOIN events e ON e.id=m.event_id WHERE m.id=$1 FOR UPDATE OF m`,[req.params.id]);
      const match=found.rows[0];
      if(!match) throw new Error('NOT_FOUND');
      if(match.visibility!=='public') throw new Error('PRIVATE');
      if(['completed','draw'].includes(match.status)) throw new Error('FINISHED');
      const player=await client.query(`SELECT 1 FROM event_registrations WHERE event_id=$1 AND user_id=$2 AND status='registered'`,[match.event_id,req.user.id]);
      if(player.rows.length) throw new Error('PLAYER');
      await client.query(`INSERT INTO match_spectators(match_id,event_id,user_id) VALUES($1,$2,$3)
        ON CONFLICT(match_id,user_id) DO NOTHING`,[match.id,match.event_id,req.user.id]);
      const count=await client.query('SELECT COUNT(*)::int AS total FROM match_spectators WHERE match_id=$1',[match.id]);
      return {spectator_count:count.rows[0].total};
    });
    return res.status(201).json({ok:true,is_spectating:true,...result});
  } catch(err) {
    const map={NOT_FOUND:[404,'Match not found.'],PRIVATE:[403,'Only public tournament matches can be spectated.'],
      FINISHED:[409,'This match has already finished.'],PLAYER:[409,'Registered players follow match updates automatically.']};
    const [status,message]=map[err.message]||[500,'Could not spectate this match.'];
    return res.status(status).json({error:message});
  }
});
router.delete('/:id/spectate', requireAuth, async (req,res) => {
  try {
    await query('DELETE FROM match_spectators WHERE match_id=$1 AND user_id=$2',[req.params.id,req.user.id]);
    const count=await query('SELECT COUNT(*)::int AS total FROM match_spectators WHERE match_id=$1',[req.params.id]);
    return res.json({ok:true,is_spectating:false,spectator_count:count.rows[0].total});
  } catch(err) { return res.status(500).json({error:'Could not stop spectating this match.'}); }
});

router.get('/:id/audit', async (req, res) => {
  try {
    const logs = await query(
      `SELECT id, match_id, actor_id, action, previous_state, new_state, reason, created_at
       FROM match_audit_log WHERE match_id = $1 ORDER BY created_at ASC`,
      [req.params.id]
    );
    return res.json({ audit_log: logs.rows });
  } catch (err) {
    return res.status(500).json({ error: 'Failed to load audit log.', detail: err.message });
  }
});

export default router;
