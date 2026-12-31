import express from 'express';
import { query, withTransaction } from '../config/db.js';
import { requireAuth } from '../middleware/auth.js';
import { attachUploadHash, singleImageUpload } from '../middleware/upload.js';
import { computeFileHash, runDeterministicChecks, verifyMatchScreenshotWithHelium } from '../lib/aiReferee.js';
import { computeNextPenalty, resolveMatchByDeadline } from '../lib/matchService.js';
import { createNotification, deliverPush } from '../lib/notifications.js';

const router = express.Router();


const opponentIdForReview = (match, userId) => match.player_a_id === userId ? match.player_b_id : match.player_a_id;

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

router.post(
  '/:id/submit',
  requireAuth,
  (req, res, next) => {
    singleImageUpload(req, res, (err) => {
      if (err) {
        return res.status(400).json({ error: err.message });
      }
      return next();
    });
  },
  attachUploadHash,
  async (req, res) => {
    try {
      if (!req.file) return res.status(400).json({ error: 'Upload a screenshot of the match result to continue.' });
      const scoreA = Number.parseInt(req.body?.claimed_score_a, 10);
      const scoreB = Number.parseInt(req.body?.claimed_score_b, 10);

      const matchRow = await query(
        `SELECT m.*, g.name AS game_name, g.default_match_format, g.verification_instructions
         FROM matches m
         JOIN events e ON e.id = m.event_id
         JOIN games g ON g.id = e.game_id
         WHERE m.id = $1
           AND EXISTS (
             SELECT 1 FROM event_registrations er
             WHERE er.event_id = e.id
               AND er.user_id = $2
               AND er.status = 'registered'
           )`,
        [req.params.id, req.user.id]
      );
      const match = matchRow.rows[0];
      if (!match) {
        return res.status(404).json({ error: 'Match not found.' });
      }

      if (['completed','draw'].includes(match.status)) return res.status(409).json({error:'This match result has already been confirmed.'});
      if (![match.player_a_id, match.player_b_id].includes(req.user.id)) {
        return res.status(403).json({ error: 'Only participating players may submit results for this match.' });
      }

      const hashesRes = await query('SELECT screenshot_hash FROM match_submissions WHERE match_id <> $1 AND screenshot_hash IS NOT NULL', [match.id]);
      const seenHashes = new Set(hashesRes.rows.map((r) => r.screenshot_hash));

      const det = runDeterministicChecks({
        fileBuffer: req.file.buffer,
        mimeType: req.file.mimetype,
        fileHash: req.fileHash,
        seenHashes,
        deadline: match.submission_deadline,
        claimedScoreA: scoreA,
        claimedScoreB: scoreB,
      });

      if (!det.passed) {
        return res.status(400).json({
          error: 'Deterministic pre-check failed.',
          failures: det.failures,
        });
      }

      const existingSubsRes = await query(
        'SELECT * FROM match_submissions WHERE match_id = $1 ORDER BY created_at ASC',
        [match.id]
      );
      const otherSub = existingSubsRes.rows.find((s) => s.submitted_by !== req.user.id);

      const aiVerdict = {
        status: 'needs_review',
        confidence: 0,
        extracted_score: { player_a: null, player_b: null },
        checks: { game_ui_consistent: false, score_matches: false, possible_manipulation: false },
        reason: 'Submission saved. AI referee review is running in the background.',
      };

      const screenshotDataUrl = `data:${req.file.mimetype};base64,${req.file.buffer.toString('base64')}`;

      const saved = await withTransaction(async (client) => {
        const subIns = await client.query(
          `INSERT INTO match_submissions (
             match_id, submitted_by, claimed_score_a, claimed_score_b,
             screenshot_url, screenshot_hash, ai_status, ai_confidence, ai_raw_json
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb)
           RETURNING *`,
          [
            match.id,
            req.user.id,
            scoreA,
            scoreB,
            screenshotDataUrl,
            req.fileHash,
            aiVerdict.status,
            aiVerdict.confidence,
            JSON.stringify(aiVerdict),
          ]
        );

        const scoresAgree = Boolean(otherSub) &&
          Number(otherSub.claimed_score_a) === scoreA &&
          Number(otherSub.claimed_score_b) === scoreB;
        const bothApproved = Boolean(otherSub) &&
          otherSub.ai_status === 'approved' && aiVerdict.status === 'approved';
        const conflict = Boolean(otherSub) && !scoresAgree;
        const nextStatus = conflict || aiVerdict.status === 'disputed' || otherSub?.ai_status === 'disputed'
          ? 'disputed'
          : scoresAgree && bothApproved ? (scoreA === scoreB ? 'draw' : 'completed')
          : 'awaiting_verification';
        const winnerId = nextStatus === 'completed'
          ? (scoreA > scoreB ? match.player_a_id : match.player_b_id)
          : null;
        const matchUpdate = await client.query(
          `UPDATE matches SET status=$1, score_a=$2, score_b=$3, winner_id=$4,
             resolved_at=CASE WHEN $6 THEN NOW() ELSE resolved_at END
           WHERE id=$5 RETURNING *`,
          [nextStatus,nextStatus==='completed'||nextStatus==='draw'?scoreA:null,
            nextStatus==='completed'||nextStatus==='draw'?scoreB:null,winnerId,match.id,
            nextStatus==='completed'||nextStatus==='draw']
        );

        await client.query(
          `INSERT INTO match_audit_log (match_id, actor_id, action, previous_state, new_state, reason)
           VALUES ($1, $2, 'result_submitted', $3::jsonb, $4::jsonb, $5)`,
          [
            match.id,
            req.user.id,
            JSON.stringify({ status: match.status }),
            JSON.stringify({ status: nextStatus, ai_status: aiVerdict.status, scoreA, scoreB, winner_id:winnerId }),
            aiVerdict.reason,
          ]
        );

        return { submission:subIns.rows[0], match:matchUpdate.rows[0] };
      });

      // Return the saved submission immediately. AI review must never hold the upload request open.
      setImmediate(async () => {
        try {
          const verdict = await verifyMatchScreenshotWithHelium({
            gameName: match.game_name,
            matchFormat: match.default_match_format,
            verificationInstructions: match.verification_instructions,
            playerAClaim: match.player_a_id === req.user.id ? scoreA : otherSub?.claimed_score_a ?? null,
            playerBClaim: match.player_b_id === req.user.id ? scoreB : otherSub?.claimed_score_b ?? null,
            imageBuffer: req.file.buffer,
            mimeType: req.file.mimetype,
          });
          await query(
            `UPDATE match_submissions
             SET ai_status=$1, ai_confidence=$2, ai_raw_json=$3::jsonb
             WHERE id=$4`,
            [verdict.status, verdict.confidence, JSON.stringify(verdict), saved.submission.id]
          );
          const allSubs = await query(
            'SELECT DISTINCT ON (submitted_by) submitted_by, claimed_score_a, claimed_score_b, ai_status FROM match_submissions WHERE match_id=$1 ORDER BY submitted_by, created_at DESC',
            [match.id]
          );
          const byPlayer = new Map(allSubs.rows.map(row => [row.submitted_by, row]));
          const subA = byPlayer.get(match.player_a_id);
          const subB = byPlayer.get(match.player_b_id);
          const haveBoth = Boolean(subA && subB);
          const scoresAgree = haveBoth &&
            Number(subA.claimed_score_a) === Number(subB.claimed_score_a) &&
            Number(subA.claimed_score_b) === Number(subB.claimed_score_b);
          const bothApproved = haveBoth && subA.ai_status === 'approved' && subB.ai_status === 'approved';
          const disputed = haveBoth && (!scoresAgree || subA.ai_status === 'disputed' || subB.ai_status === 'disputed');
          const finalStatus = disputed ? 'disputed' :
            scoresAgree && bothApproved
              ? (Number(subA.claimed_score_a) === Number(subA.claimed_score_b) ? 'draw' : 'completed')
              : 'awaiting_verification';
          const scoreAValue = ['completed','draw'].includes(finalStatus) ? Number(subA.claimed_score_a) : null;
          const scoreBValue = ['completed','draw'].includes(finalStatus) ? Number(subA.claimed_score_b) : null;
          const winnerId = finalStatus === 'completed'
            ? (scoreAValue > scoreBValue ? match.player_a_id : match.player_b_id)
            : null;
          await query(
            `UPDATE matches SET status=$1, score_a=$2, score_b=$3, winner_id=$4,
               resolved_at=CASE WHEN $5 THEN NOW() ELSE resolved_at END
             WHERE id=$6`,
            [finalStatus, scoreAValue, scoreBValue, winnerId,
              ['completed','draw'].includes(finalStatus), match.id]
          );
          await query(
            `INSERT INTO match_audit_log (match_id, actor_id, action, previous_state, new_state, reason)
          if (['completed','draw'].includes(finalStatus)) await applyConfirmedMatchOutcome(match.id);
             VALUES ($1,$2,'ai_review_completed',$3::jsonb,$4::jsonb,$5)`,
            [match.id, req.user.id,
              JSON.stringify({status:'awaiting_verification'}),
              JSON.stringify({status:finalStatus,ai_status:verdict.status,scoreA:scoreAValue,scoreB:scoreBValue,winner_id:winnerId}),
              verdict.reason]
          );
          if (opponentIdForReview(match, req.user.id)) {
            const opponent = opponentIdForReview(match, req.user.id);
            const body = finalStatus === 'completed' || finalStatus === 'draw'
              ? 'The AI referee approved both matching match submissions.'
              : finalStatus === 'disputed'
                ? 'The match result needs manual review because the submissions conflict or were flagged.'
                : 'The AI referee review finished. The match is awaiting the remaining player or moderator verification.';
            await query(
              `INSERT INTO notifications (user_id,type,title,message,body,data)
               VALUES ($1,'match_result_review',$2,$3,$3,$4::jsonb)`,
              [opponent, 'Match review update', body, JSON.stringify({match_id:match.id,event_id:match.event_id})]
            );
            await deliverPush(opponent,{title:'Match review update',body,url:'/?match='+match.id,tag:'match-review-'+match.id}).catch(()=>null);
          }
        } catch (reviewError) {
          console.error('ZELOS background AI review failed; submission remains saved for human review:', {
            matchId: match.id, submissionId: saved.submission.id, message: reviewError.message,
          });
        }
      });

      const opponentId = match.player_a_id === req.user.id ? match.player_b_id : match.player_a_id;
      if (opponentId) {
        const title = ['completed','draw'].includes(saved.match.status)
          ? 'Match result confirmed'
          : saved.match.status === 'disputed' ? 'Match result needs review' : 'New match result submitted';
        const body = ['completed','draw'].includes(saved.match.status)
          ? 'Both players submitted matching results and the AI referee approved the evidence.'
          : saved.match.status === 'disputed'
            ? 'A result was submitted for your match and has been flagged for review.'
            : 'Your opponent submitted a match result. Open the match to review it.';
        await query(
          `INSERT INTO notifications (user_id,type,title,message,body,data)
           VALUES ($1,'match_result',$2,$3,$3,$4::jsonb)`,
          [opponentId,title,body,JSON.stringify({match_id:match.id,event_id:match.event_id})]
        );
        await deliverPush(opponentId,{title,body,url:'/?match='+match.id,tag:'match-'+match.id}).catch(()=>null);
      }
      if (['completed','draw'].includes(saved.match.status)) {
        await applyConfirmedMatchOutcome(saved.match.id);
        const eventInfo = await query('SELECT host_id,event_type,title,prize_mode FROM events WHERE id=$1',[match.event_id]);
        const event = eventInfo.rows[0];
        if (event?.event_type === 'league') {
          const progress = await query(
            `SELECT COUNT(*)::int AS total,
                    COUNT(*) FILTER (WHERE status NOT IN ('completed','draw'))::int AS pending
             FROM matches WHERE event_id=$1`,[match.event_id]
          );
          if (Number(progress.rows[0]?.total||0)>0 && Number(progress.rows[0]?.pending||0)===0) {
            const bodyReady='All league matches in '+event.title+' are complete. Final standings and rewards can now be issued.';
            const ready = await query(
              `INSERT INTO notifications (user_id,type,title,message,body,data,dedupe_key)
               VALUES ($1,'league_ready','League ready for final results',$2,$2,$3::jsonb,$4)
               ON CONFLICT (user_id,dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING RETURNING id`,
              [event.host_id,bodyReady,JSON.stringify({event_id:match.event_id}), 'league-ready:'+match.event_id]
            );
            if (ready.rows.length) await deliverPush(event.host_id,{title:'League ready for final results',body:bodyReady,url:'/?event='+match.event_id,tag:'league-ready-'+match.event_id}).catch(()=>null);
          }
        }
      }
      return res.status(201).json({ submission: saved.submission, match:saved.match, ai_verdict: aiVerdict });
    } catch (err) {
      console.error('ZELOS match result submission failed:', {
        matchId: req.params.id,
        userId: req.user?.id,
        code: err.code || null,
        message: err.message,
      });
      return res.status(500).json({ error: 'Match result submission failed. Please try again or contact support if it continues.' });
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

      const subs = await client.query('SELECT * FROM match_submissions WHERE match_id = $1 ORDER BY created_at ASC', [m.id]);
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
