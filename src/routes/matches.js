import express from 'express';
import { query, withTransaction } from '../config/db.js';
import { requireAuth } from '../middleware/auth.js';
import { attachUploadHash, singleImageUpload } from '../middleware/upload.js';
import { computeFileHash, runDeterministicChecks, verifyMatchScreenshotWithHelium } from '../lib/aiReferee.js';
import { computeNextPenalty, resolveMatchByDeadline } from '../lib/matchService.js';
import { deliverPush } from '../lib/notifications.js';

const router = express.Router();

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
      const scoreA = Number.parseInt(req.body?.claimed_score_a, 10);
      const scoreB = Number.parseInt(req.body?.claimed_score_b, 10);

      const matchRow = await query(
        `SELECT m.*, g.name AS game_name, g.default_match_format, g.verification_instructions
         FROM matches m
         JOIN events e ON e.id = m.event_id
         JOIN games g ON g.id = e.game_id
         WHERE m.id = $1`,
        [req.params.id]
      );
      const match = matchRow.rows[0];
      if (!match) {
        return res.status(404).json({ error: 'Match not found.' });
      }

      if (![match.player_a_id, match.player_b_id].includes(req.user.id)) {
        return res.status(403).json({ error: 'Only participating players may submit results for this match.' });
      }

      const hashesRes = await query('SELECT screenshot_hash FROM match_submissions');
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

      const aiVerdict = await verifyMatchScreenshotWithHelium({
        gameName: match.game_name,
        matchFormat: match.default_match_format,
        verificationInstructions: match.verification_instructions,
        playerAClaim: match.player_a_id === req.user.id ? scoreA : otherSub?.claimed_score_a ?? null,
        playerBClaim: match.player_b_id === req.user.id ? scoreB : otherSub?.claimed_score_b ?? null,
        imageBuffer: req.file.buffer,
        mimeType: req.file.mimetype,
      });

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

        const nextStatus = aiVerdict.status === 'disputed' ? 'disputed' : 'awaiting_verification';
        await client.query(
          'UPDATE matches SET status = $1 WHERE id = $2',
          [nextStatus, match.id]
        );

        await client.query(
          `INSERT INTO match_audit_log (match_id, actor_id, action, previous_state, new_state, reason)
           VALUES ($1, $2, 'result_submitted', $3::jsonb, $4::jsonb, $5)`,
          [
            match.id,
            req.user.id,
            JSON.stringify({ status: match.status }),
            JSON.stringify({ status: nextStatus, ai_status: aiVerdict.status, scoreA, scoreB }),
            aiVerdict.reason,
          ]
        );

        return subIns.rows[0];
      });

      const opponentId = match.player_a_id === req.user.id ? match.player_b_id : match.player_a_id;
      if (opponentId) {
        const title = aiVerdict.status === 'disputed' ? 'Match result needs review' : 'New match result submitted';
        const body = aiVerdict.status === 'disputed'
          ? 'A result was submitted for your match and has been flagged for review.'
          : 'Your opponent submitted a match result. Open the match to review it.';
        await query(
          `INSERT INTO notifications (user_id,type,title,message,body,data)
           VALUES ($1,'match_result',$2,$3,$3,$4::jsonb)`,
          [opponentId,title,body,JSON.stringify({match_id:match.id,event_id:match.event_id})]
        );
        await deliverPush(opponentId,{title,body,url:'/?match='+match.id,tag:'match-'+match.id}).catch(()=>null);
      }
      return res.status(201).json({ submission: saved, ai_verdict: aiVerdict });
    } catch (err) {
      return res.status(500).json({ error: 'Match result submission failed.', detail: err.message });
    }
  }
);

router.post('/:id/resolve-deadline', requireAuth, async (req, res) => {
  try {
    const out = await withTransaction(async (client) => {
      const mRes = await client.query('SELECT * FROM matches WHERE id = $1 FOR UPDATE', [req.params.id]);
      const m = mRes.rows[0];
      if (!m) throw new Error('NOT_FOUND');

      const subs = await client.query('SELECT * FROM match_submissions WHERE match_id = $1', [m.id]);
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

    return res.json({ match: out });
  } catch (err) {
    if (err.message === 'NOT_FOUND') {
      return res.status(404).json({ error: 'Match not found.' });
    }
    return res.status(500).json({ error: 'Deadline resolution failed.', detail: err.message });
  }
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
