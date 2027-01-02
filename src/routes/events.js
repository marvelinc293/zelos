import express from 'express';
import crypto from 'crypto';
import { query, withTransaction } from '../config/db.js';
import { requireAuth } from '../middleware/auth.js';
import { attachUploadHash, singleImageUpload } from '../middleware/upload.js';
import {
  generateAccessCode,
  isAccessCodeValid,
  validatePlayerCapacity,
} from '../lib/rules.js';
import { computeLeagueStandings, generateKnockoutBracket, generateLeagueFixtures } from '../lib/bracket.js';
import { createNotification, deliverPush } from '../lib/notifications.js';
import { paymentGateway } from '../adapters/paymentGateway.js';

const router = express.Router();

// Default non-monetary entry fees are assigned by game tier, never by the host.
function defaultEntryZpFee(game, maxPlayers, rewardType) {
  // Tournament size controls the ZP entry charge. Monetary events also
  // collect the host-configured naira ticket amount separately.
  if (rewardType === 'monetary') return Number(maxPlayers) <= 16 ? 5 : 10;
  if (Number(maxPlayers) <= 16) return 1;
  if (Number(maxPlayers) <= 64) return 5;
  return 10;
}


const HOSTING_PRICES = {
  // Small non-monetary tournaments (up to 16 players) cost 1 ZP to host.
  // Medium non-monetary tournaments cost 3 ZP; larger tiers retain scaled fees.
  non_monetary: { 4: 1, 8: 1, 16: 1, 32: 3, 64: 5, 128: 10, 256: 20 },
  // Monetary tournaments: 5 ZP to host up to 16 players; 20 ZP above 16.
  monetary: { 4: 5, 8: 5, 16: 5, 32: 20, 64: 20, 128: 20, 256: 20 },
};

function competitionFormatOptions(game) {
  const name = String(game?.name || '').toLowerCase();
  const category = String(game?.category || '').toLowerCase();
  if (category.includes('football') || name.includes('dls') || ['nba 2k','madden nfl','mlb the show','tennis clash','rocket league'].some(x => name.includes(x))) {
    return [
      { id: 'single_match', label: 'Single match (1v1 or game-supported teams)' },
      { id: 'home_away_aggregate', label: 'Two-leg knockout tournament — First leg + Second leg' },
      { id: 'league_table', label: 'League — Round-robin table' },
      { id: 'groups_knockout', label: 'League stage followed by knockout stage' },
      { id: 'single_elimination', label: 'Knockout tournament — Single-elimination bracket' },
    ];
  }
  if (name.includes('pubg') || name.includes('free fire') || name.includes('fortnite') || name.includes('apex') || name.includes('blood strike')) {
    return [
      { id: 'br_solo', label: 'Battle Royale — Solo' },
      { id: 'br_duo', label: 'Battle Royale — Duo' },
      { id: 'br_squad', label: 'Battle Royale — Squad' },
      { id: 'br_multi_round', label: 'Multi-round placement and elimination points' },
    ];
  }
  if (category.includes('battle royale') || name.includes('valorant') || name.includes('counter-strike') || name.includes('overwatch') || name.includes('call of duty')) {
    return [
      { id: 'team_bo1', label: 'Team versus team — Best of 1' },
      { id: 'team_bo3', label: 'Team versus team — Best of 3' },
      { id: 'team_bo5', label: 'Team versus team — Best of 5' },
      { id: 'team_groups_knockout', label: 'Team groups followed by knockout' },
      { id: 'team_league', label: 'Team league table' },
    ];
  }
  if (category.includes('moba') || name.includes('hearthstone') || name.includes('teamfight tactics')) {
    return [
      { id: 'moba_bo1', label: 'Match series — Best of 1' },
      { id: 'moba_bo3', label: 'Match series — Best of 3' },
      { id: 'moba_bo5', label: 'Match series — Best of 5' },
      { id: 'moba_groups_knockout', label: 'Groups followed by knockout' },
      { id: 'moba_league', label: 'League table' },
    ];
  }
  if (['tekken','mortal kombat','street fighter','smash'].some(x => name.includes(x))) {
    return [
      { id: 'fighting_bo3', label: '1v1 — Best of 3 games' },
      { id: 'fighting_bo5', label: '1v1 — Best of 5 games' },
      { id: 'fighting_double_elim', label: 'Double-elimination bracket' },
      { id: 'fighting_single_elim', label: 'Single-elimination bracket' },
    ];
  }
  if (category.includes('racing')) {
    return [
      { id: 'race_single', label: 'Single race — finishing position' },
      { id: 'race_time_trial', label: 'Time trial — fastest time' },
      { id: 'race_points', label: 'Multi-race points championship' },
      { id: 'race_cumulative', label: 'Cumulative leaderboard' },
    ];
  }
  return [
    { id: 'casual_1v1', label: '1v1 match' },
    { id: 'casual_bo3', label: '1v1 — Best of 3' },
    { id: 'casual_round_robin', label: 'Round-robin league' },
    { id: 'casual_swiss', label: 'Swiss rounds' },
    { id: 'casual_knockout', label: 'Knockout bracket' },
  ];
}


/**
 * AI-assisted round planner: derives the round count from the competition format
 * and distributes round submission cutoffs evenly across the host's tournament
 * window. The host supplies only start/end; the server owns the schedule.
 */
function scheduleRoundsWithAI({ startsAt, endsAt, maxPlayers, eventType, formatId }) {
  const start = new Date(startsAt).getTime();
  const end = new Date(endsAt).getTime();
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) {
    throw new Error('INVALID_TOURNAMENT_WINDOW');
  }
  const players = Math.max(2, Number(maxPlayers) || 2);
  const knockoutRounds = Math.max(1, Math.ceil(Math.log2(players)));
  let rounds = knockoutRounds;
  if (/home_away_aggregate/.test(String(formatId || ''))) {
    rounds = 2; // First leg and second leg, with one aggregate result.
  } else if (/round_robin|league/.test(String(formatId || '')) || eventType === 'league') {
    rounds = players % 2 === 0 ? players - 1 : players;
  } else if (/swiss/.test(String(formatId || ''))) {
    rounds = Math.max(1, Math.ceil(Math.log2(players)) + 1);
  } else if (/groups_knockout|multi_round|points|cumulative/.test(String(formatId || ''))) {
    rounds = Math.max(2, knockoutRounds + 1);
  } else if (/single_match|race_single|race_time_trial|casual_1v1/.test(String(formatId || ''))) {
    rounds = 1;
  }
  rounds = Math.min(32, Math.max(1, rounds));
  const windowMs = end - start;
  // Short tournaments are valid. Keep each AI-generated round slot at least
  // one minute where possible; the previous five-minute minimum rejected
  // ordinary same-day events even when the supplied start/end window was valid.
  const minimumSlotMs = 60 * 1000;
  if (windowMs < rounds * minimumSlotMs) {
    throw new Error('TOURNAMENT_WINDOW_TOO_SHORT');
  }
  return Array.from({ length: rounds }, (_, index) => ({
    round_number: index + 1,
    deadline_at: new Date(start + Math.round(windowMs * (index + 1) / rounds)).toISOString(),
  }));
}

function validCompetitionFormat(game, formatId) {
  return competitionFormatOptions(game).some(option => option.id === formatId);
}

// Public discovery: never returns private events unless matched by valid non-expired access code
router.get('/', async (req, res) => {
  try {
    // Keep public discovery read-only and fast. Tournament starts and fixture
    // generation are handled by the single-flight background scheduler, not
    // by every visitor's homepage request.
    const { q, game_id, status } = req.query || {};
    const clauses = ["e.visibility = 'public'"];
    const params = [];

    if (game_id) {
      const gid = Number.parseInt(game_id, 10);
      if (Number.isInteger(gid)) {
        params.push(gid);
        clauses.push(`e.game_id = $${params.length}`);
      }
    }

    if (status && ['open', 'live', 'completed'].includes(String(status))) {
      params.push(String(status));
      clauses.push(`e.status = $${params.length}`);
    }

    if (q && String(q).trim()) {
      params.push(`%${String(q).trim()}%`);
      clauses.push(`(e.title ILIKE $${params.length} OR g.name ILIKE $${params.length})`);
    }

    if (q && String(q).trim()) {
      await query(`UPDATE events SET search_count = search_count + 1
        WHERE visibility='public' AND (title ILIKE $1 OR game_id IN (SELECT id FROM games WHERE name ILIKE $1))`,
        [`%${String(q).trim()}%`]);
    }
    const rows = await query(
      `SELECT e.id, e.title, e.event_type, e.visibility, e.image_url, e.max_players,
              e.entry_fee, e.entry_zp_fee, e.guaranteed_prize_pool, e.escrow_funded, e.registration_deadline,
              e.starts_at, e.ends_at, e.status, e.is_featured, e.tier_rank, e.rules_text, e.round_submission_deadlines,
              e.prize_mode, e.prize_details, e.prize_total, e.reward_type, e.competition_format, e.game_type, e.hosting_cost_zp, e.promoted_until, e.search_count, e.created_at,
              g.id AS game_id, g.name AS game_name, g.category AS game_category,
              '/api/games/art/' || g.slug || '?type=logo&v=8' AS game_icon_asset,
              '/api/games/art/' || g.slug || '?type=cover&v=8' AS game_cover_asset,
              EXISTS(SELECT 1 FROM event_streams es WHERE es.event_id=e.id AND es.is_live=TRUE) AS has_live_stream,
              (SELECT es.stream_url FROM event_streams es WHERE es.event_id=e.id AND es.is_live=TRUE ORDER BY es.updated_at DESC LIMIT 1) AS live_stream_url,
              (SELECT es.title FROM event_streams es WHERE es.event_id=e.id AND es.is_live=TRUE ORDER BY es.updated_at DESC LIMIT 1) AS live_stream_title,
              u.username AS host_username,
              (SELECT COUNT(*)::int FROM event_registrations er WHERE er.event_id = e.id AND er.status = 'registered') AS registered_count,
              (SELECT COUNT(*)::int FROM event_spectators sp WHERE sp.event_id = e.id) AS spectator_count,
              (e.entry_fee * (SELECT COUNT(*) FROM event_registrations er2 WHERE er2.event_id=e.id AND er2.status='registered')) AS estimated_income
       FROM events e
       JOIN games g ON g.id = e.game_id
       JOIN users u ON u.id = e.host_id
       WHERE ${clauses.join(' AND ')}
       ORDER BY (e.promoted_until > NOW()) DESC, e.is_featured DESC, e.tier_rank DESC, e.starts_at ASC
       LIMIT 50`,
      params
    );

    return res.json({ events: rows.rows });
  } catch (err) {
    return res.status(500).json({ error: 'Failed to load events.', detail: err.message });
  }
});

router.post('/lookup-code', async (req, res) => {
  try {
    const { access_code } = req.body || {};
    if (!access_code || !String(access_code).trim()) {
      return res.status(400).json({ error: 'Access code is required.' });
    }

    const found = await query(
      `SELECT e.*, g.name AS game_name, u.username AS host_username
       FROM events e
       JOIN games g ON g.id = e.game_id
       JOIN users u ON u.id = e.host_id
       WHERE UPPER(e.access_code) = UPPER($1)`,
      [String(access_code).trim()]
    );
    const ev = found.rows[0];

    if (
      !ev ||
      !isAccessCodeValid({
        code: access_code,
        expectedCode: ev.access_code,
        expiresAt: ev.access_code_expires_at,
        eventStatus: ev.status,
      })
    ) {
      return res.status(404).json({ error: 'Invalid or expired event access code.' });
    }

    return res.json({ event: ev });
  } catch (err) {
    return res.status(500).json({ error: 'Access code lookup failed.', detail: err.message });
  }
});

router.post(
  '/',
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
      const {
        title,
        game_type,
        access_code,
        game_id,
        event_type,
        visibility,
        max_players,
        entry_fee,
        entry_zp_fee,
        guaranteed_prize_pool,
        registration_deadline,
        starts_at,
        ends_at,
        replay_saving_enabled,
        replay_price,
        tier_rank,
        rules_text,
        round_submission_deadlines: rawRoundDeadlines,
        prize_mode,
        prize_details: rawPrizeDetails,
        prize_total,
        reward_type,
        no_refund_ack,
        promote_to_top,
        competition_format: rawCompetitionFormat,
      } = req.body || {};

      const cleanTitle = String(title || '').trim();
      const cleanGameType = String(game_type || '').trim().slice(0, 120);
      const gameIdNum = Number.parseInt(game_id, 10);
      const maxPlayersNum = Number.parseInt(max_players, 10);
      const tierNum = Number.parseInt(tier_rank || '1', 10);
      const normalizedType = event_type === 'league' ? 'league' : 'tournament';
      const normalizedRewardType = reward_type === 'monetary' ? 'monetary' : 'non_monetary';
      if (normalizedRewardType === 'monetary' && no_refund_ack !== 'true' && no_refund_ack !== true) return res.status(400).json({ error: 'You must acknowledge the monetary event no-refund policy before creating this event.' });
      const requestedCashEntryFee = Number(entry_fee || 0);
      if (!Number.isFinite(requestedCashEntryFee) || requestedCashEntryFee < 0 || requestedCashEntryFee > 1000000) {
        return res.status(400).json({ error: 'Monetary entry fee must be between ₦0 and ₦1,000,000.' });
      }
      if (normalizedRewardType === 'monetary' && requestedCashEntryFee <= 0) {
        return res.status(400).json({ error: 'Enter the monetary entry fee amount in naira.' });
      }
      let competitionFormat = {};
      try {
        competitionFormat = typeof rawCompetitionFormat === 'string'
          ? JSON.parse(rawCompetitionFormat || '{}')
          : (rawCompetitionFormat || {});
      } catch {
        return res.status(400).json({ error: 'Competition format must be valid.' });
      }
      // Round dates are generated by the server-side AI scheduler after validating the tournament window.
      const cleanRules = String(rules_text || '').trim();
      let prizeDetails;
      try { prizeDetails = typeof rawPrizeDetails === 'string' ? JSON.parse(rawPrizeDetails || '{}') : (rawPrizeDetails || {}); }
      catch { return res.status(400).json({ error: 'Prize details must be valid JSON.' }); }
      const normalizedPrizeMode = prize_mode === 'custom' ? 'custom' : 'zelos_points';
      // ZELOS Points are the canonical default prize; never persist empty or client-altered defaults.
      if (normalizedPrizeMode === 'zelos_points') {
        prizeDetails = { first: 5, second: 3, third: 2, unit: 'ZP' };
      }
      const normalizedPrizeTotal = normalizedPrizeMode === 'custom' ? Number(prize_total || 0) : 0;
      if (normalizedRewardType === 'monetary' && normalizedPrizeMode !== 'custom') {
        return res.status(400).json({ error: 'Monetary events must use a cash prize pool.' });
      }
      if (normalizedRewardType === 'non_monetary' && normalizedPrizeMode === 'custom') {
        return res.status(400).json({ error: 'Choose Monetary event for cash prize pools.' });
      }
      if (!prizeDetails || typeof prizeDetails !== 'object' || !Number.isFinite(normalizedPrizeTotal) || normalizedPrizeTotal < 0 ||
          (normalizedPrizeMode === 'custom' && [prizeDetails.first,prizeDetails.second,prizeDetails.third].some(v => !Number.isFinite(Number(v)) || Number(v) < 0))) {
        return res.status(400).json({ error: 'Enter valid first, second and third place prizes.' });
      }
      if (normalizedPrizeMode === 'custom' && Math.abs(Number(prizeDetails.first)+Number(prizeDetails.second)+Number(prizeDetails.third)-normalizedPrizeTotal) > 0.01) {
        return res.status(400).json({ error: 'Prize total does not match the three prize amounts.' });
      }

      if (!cleanTitle || !cleanGameType || !cleanRules || !Number.isInteger(gameIdNum) || !starts_at || !ends_at ) {
        return res.status(400).json({ error: 'Missing required event fields.' });
      }
      const startMs = new Date(starts_at).getTime();
      const endMs = new Date(ends_at).getTime();
      if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || startMs >= endMs) {
        return res.status(400).json({ error: 'The tournament end time must be after its start.' });
      }

      const roundDeadlines = scheduleRoundsWithAI({
        startsAt: starts_at, endsAt: ends_at, maxPlayers: maxPlayersNum,
        eventType: normalizedType, formatId: String(competitionFormat.id || ''),
      });

      const capCheck = validatePlayerCapacity(normalizedType, maxPlayersNum);
      if (!capCheck.valid) {
        return res.status(400).json({ error: capCheck.error });
      }

      const hostingCostZp = HOSTING_PRICES[normalizedRewardType][maxPlayersNum];
      if (!Number.isInteger(hostingCostZp)) return res.status(400).json({ error: 'Choose a supported event capacity.' });

      // Highest-tier events must remain public
      const normalizedVisibility =
        tierNum >= 5 || visibility !== 'private' ? 'public' : 'private';
      const promoteToTop = promote_to_top === true || promote_to_top === 'true' || promote_to_top === 'on';
      if (promoteToTop && normalizedVisibility !== 'public') return res.status(400).json({ error: 'Only public tournaments can be promoted.' });
      const promotionCostZp = promoteToTop ? 10 : 0;
      const suppliedAccessCode = String(access_code || '').trim().toUpperCase();
      if (normalizedVisibility === 'private' && suppliedAccessCode && !/^[A-Z0-9-]{4,32}$/.test(suppliedAccessCode)) {
        return res.status(400).json({ error: 'Private access codes must be 4–32 letters, numbers or hyphens.' });
      }

      const created = await withTransaction(async (client) => {
        const hostRow = await client.query(
          'SELECT id, role FROM users WHERE id = $1 FOR UPDATE',
          [req.user.id]
        );
        const host = hostRow.rows[0];

        if (host.role !== 'admin') {
          const pointsRow = await client.query(
            'SELECT COALESCE(SUM(delta), 0)::int AS balance FROM points_transactions WHERE user_id = $1',
            [host.id]
          );
          if (Number(pointsRow.rows[0]?.balance ?? 0) < hostingCostZp + promotionCostZp) {
            throw new Error('INSUFFICIENT_HOSTING_ZP');
          }
          await client.query(
            'INSERT INTO points_transactions (user_id, delta, reason) VALUES ($1, $2, $3)',
            [host.id, -hostingCostZp, 'Event hosting fee: ' + hostingCostZp + ' ZP']
          );
          if (promotionCostZp > 0) {
            await client.query(
              'INSERT INTO points_transactions (user_id, delta, reason) VALUES ($1, $2, $3)',
              [host.id, -promotionCostZp, 'Tournament top-carousel promotion: 10 ZP']
            );
          }
        }

        const gameRes = await client.query(
          "SELECT id, name, category FROM games WHERE id = $1 AND status = 'active'",
          [gameIdNum]
        );
        const selectedGame = gameRes.rows[0];
        if (!selectedGame) throw new Error('GAME_NOT_FOUND');
        const finalEntryZpFee = defaultEntryZpFee(selectedGame, maxPlayersNum, normalizedRewardType);
        const formatId = String(competitionFormat.id || '');
        if (!formatId || !validCompetitionFormat(selectedGame, formatId)) throw new Error('INVALID_COMPETITION_FORMAT');
        competitionFormat = {
          id: formatId,
          label: competitionFormatOptions(selectedGame).find(item => item.id === formatId).label,
        };

        const replayCfgRes = await client.query(
          "SELECT value_json FROM platform_config WHERE key = 'replay_policy'"
        );
        const defaultReplayPrice = Number(replayCfgRes.rows[0]?.value_json?.default_price ?? 1000);
        const finalReplayPrice =
          replay_price !== undefined && replay_price !== '' ? Number(replay_price) : defaultReplayPrice;

        const code = normalizedVisibility === 'private' && suppliedAccessCode ? suppliedAccessCode : generateAccessCode(8);
        const imageDataUrl = req.file?.buffer ? `data:${req.file.mimetype};base64,${req.file.buffer.toString('base64')}` : null;

        const inserted = await client.query(
          `INSERT INTO events (
             host_id, game_id, title, event_type, visibility, access_code,
             access_code_expires_at, image_url, image_hash, max_players,
             entry_fee, guaranteed_prize_pool, escrow_funded,
             prize_mode, prize_details, prize_total, reward_type, entry_zp_fee, competition_format, hosting_cost_zp,
             registration_deadline, starts_at, ends_at, status, promoted_until,
             replay_saving_enabled, replay_price, tier_rank, rules_text, round_submission_deadlines, game_type
           ) VALUES (
             $1, $2, $3, $4, $5, $6,
             $7::timestamptz, $8, $9, $10,
             $11, $12, FALSE,
             $13, $14::jsonb, $15, $16, $17, $18::jsonb, $19,
             $20::timestamptz, $21::timestamptz, $22::timestamptz, 'open', CASE WHEN $28 THEN $22::timestamptz ELSE NULL END,
             $23, $24, $25, $26, $27::jsonb, $29
           ) RETURNING *`,
          [
            host.id,
            gameIdNum,
            cleanTitle,
            normalizedType,
            normalizedVisibility,
            code,
            ends_at,
            imageDataUrl,
            req.fileHash,
            maxPlayersNum,
            normalizedRewardType === 'monetary' ? requestedCashEntryFee : 0,
            Number(guaranteed_prize_pool || 0),
            normalizedPrizeMode,
            JSON.stringify(prizeDetails),
            normalizedPrizeTotal,
            normalizedRewardType,
            finalEntryZpFee,
            JSON.stringify(competitionFormat),
            hostingCostZp,
            ends_at,
            starts_at,
            ends_at,
            Boolean(replay_saving_enabled === true || replay_saving_enabled === 'true'),
            finalReplayPrice,
            tierNum,
            cleanRules,
            JSON.stringify(roundDeadlines.map((item) => ({ round_number: Number(item.round_number), deadline_at: new Date(item.deadline_at).toISOString() }))),
            promoteToTop,
            cleanGameType,
          ]
        );

        return inserted.rows[0];
      });

      return res.status(201).json({ event: created, promotion: { enabled: promoteToTop, cost_zp: promotionCostZp } });
    } catch (err) {
      console.error('ZELOS event creation failed:', err?.code || err?.message || err);
      if (err.message === 'INSUFFICIENT_HOSTING_ZP') return res.status(402).json({ error: 'Insufficient ZP for this event. Purchase more ZP to continue.' });
      if (err.message === 'INVALID_COMPETITION_FORMAT') return res.status(400).json({ error: 'Choose a competition format supported by the selected game.' });
      if (err.message === 'GAME_NOT_FOUND') return res.status(404).json({ error: 'Selected game is unavailable.' });
      if (err.message === 'TOURNAMENT_WINDOW_TOO_SHORT') return res.status(400).json({ error: 'The selected start and end times are too close for the chosen competition format. Extend the tournament window and try again.' });
      if (err.message === 'INVALID_TOURNAMENT_WINDOW') return res.status(400).json({ error: 'The tournament end time must be after its start time.' });
      return res.status(500).json({ error: 'Could not create event. Please try again.', detail: err.message });
    }
  }
);

router.delete('/:id', requireAuth, async (req, res) => {
  try {
    const deleted = await withTransaction(async client => {
      const found = await client.query('SELECT * FROM events WHERE id=$1 FOR UPDATE',[req.params.id]);
      const event = found.rows[0];
      if (!event) throw new Error('NOT_FOUND');
      if (event.host_id !== req.user.id && req.user.role !== 'admin') throw new Error('FORBIDDEN');
      if (event.reward_type === 'monetary' || Number(event.entry_fee)>0 || Number(event.guaranteed_prize_pool)>0 || Number(event.prize_total)>0 || event.escrow_funded) throw new Error('HAS_MONEY');
      const ledger = await client.query(`SELECT 1 FROM ledger_accounts la
        LEFT JOIN ledger_transactions lt ON lt.debit_account_id=la.id OR lt.credit_account_id=la.id
        WHERE la.event_id=$1 AND (la.balance<>0 OR lt.id IS NOT NULL) LIMIT 1`,[event.id]);
      if (ledger.rows.length) throw new Error('HAS_MONEY');
      await client.query('DELETE FROM ledger_accounts WHERE event_id=$1',[event.id]);
      return (await client.query('DELETE FROM events WHERE id=$1 RETURNING id',[event.id])).rows[0];
    });
    return res.json({ok:true,event_id:deleted.id});
  } catch(err) {
    const map={NOT_FOUND:[404,'Tournament not found.'],FORBIDDEN:[403,'Only the host or an administrator can delete this tournament.'],HAS_MONEY:[409,'Monetary events cannot be deleted. They remain permanently available for records and audit.']};
    const [status,message]=map[err.message]||[500,'Could not delete tournament.'];
    return res.status(status).json({error:message});
  }
});

router.post('/:id/placements', requireAuth, async (req, res) => {
  try {
    const placements = req.body?.placements;
    if (!Array.isArray(placements) || placements.length < 1 || placements.length > 256) {
      return res.status(400).json({ error: 'Provide a placements array.' });
    }
    const normalized = placements.map(p => ({
      user_id: String(p.user_id || ''),
      position: Number.parseInt(p.position, 10),
    }));
    if (normalized.some(p => !p.user_id || !Number.isInteger(p.position) || p.position < 1) ||
        new Set(normalized.map(p => p.user_id)).size !== normalized.length ||
        new Set(normalized.map(p => p.position)).size !== normalized.length) {
      return res.status(400).json({ error: 'Each participant and finishing position must be unique and valid.' });
    }
    const result = await withTransaction(async (client) => {
      const eventRes = await client.query(
        'SELECT id, host_id, game_id, event_type, status, ends_at, prize_mode FROM events WHERE id = $1 FOR UPDATE',
        [req.params.id]
      );
      const event = eventRes.rows[0];
      if (!event) throw new Error('NOT_FOUND');
      if (event.host_id !== req.user.id && req.user.role !== 'admin') throw new Error('FORBIDDEN');
      const progress = event.event_type === 'league'
        ? await client.query(
            `SELECT COUNT(*)::int AS total,
                    COUNT(*) FILTER (WHERE status NOT IN ('completed','draw'))::int AS pending
             FROM matches WHERE event_id=$1`,[event.id])
        : {rows:[{total:0,pending:1}]};
      const leagueFinishedEarly = event.event_type === 'league' &&
        Number(progress.rows[0]?.total||0) > 0 && Number(progress.rows[0]?.pending||0) === 0;
      if (new Date(event.ends_at).getTime() > Date.now() && !leagueFinishedEarly) throw new Error('EVENT_NOT_ENDED');
      const already = await client.query(
        'SELECT 1 FROM event_registrations WHERE event_id = $1 AND placement_points_awarded > 0 LIMIT 1',
        [event.id]
      );
      if (already.rows.length) throw new Error('ALREADY_AWARDED');
      const pushJobs = [];
      for (const item of normalized) {
        const reg = await client.query(
          `UPDATE event_registrations SET final_position = $1
           WHERE event_id = $2 AND user_id = $3 AND status = 'registered'
           RETURNING user_id`,
          [item.position, event.id, item.user_id]
        );
        if (!reg.rows[0]) throw new Error('INVALID_PARTICIPANT');
        const award = item.position === 1 ? 5 : item.position === 2 ? 3 : item.position === 3 ? 2 : 0;
        await client.query(
          `INSERT INTO player_stats (user_id, game_id, wins, losses, draws, points, elo_rating)
           VALUES ($1, $2, 0, 0, 0, 0, 1200) ON CONFLICT DO NOTHING`,
          [item.user_id, event.game_id]
        );
        await client.query(
          `UPDATE player_stats SET points = points + $1,
             wins = wins + CASE WHEN $2 = 1 THEN 1 ELSE 0 END,
             losses = losses + CASE WHEN $2 > 1 THEN 1 ELSE 0 END,
             updated_at = NOW()
           WHERE user_id = $3 AND game_id = $4`,
          [award, item.position, item.user_id, event.game_id]
        );
        await client.query(
          `UPDATE event_registrations SET placement_points_awarded = $1
           WHERE event_id = $2 AND user_id = $3`,
          [award, event.id, item.user_id]
        );
        if (award > 0) {
          await client.query(
            `INSERT INTO points_transactions (user_id, event_id, delta, reason)
             VALUES ($1, $2, $3, $4)`,
            [item.user_id, event.id, award, `Tournament placement reward: position ${item.position}`]
          );
        }
        const notice = await createNotification(client,item.user_id,{
          type:'tournament_results',title:'Tournament results finalized',
          body:`You finished in position ${item.position} in this tournament${award>0?` and received ${award} ZELOS Points.`:'.'}`,
          data:{event_id:event.id,position:item.position,points_awarded:award},
          dedupeKey:'tournament-results:'+event.id
        });
        pushJobs.push({userId:item.user_id,payload:{title:notice.title,body:notice.body,url:'/?event='+event.id,tag:'results-'+event.id}});
        // Award repeatable medal milestones in batches: 5 gold, 10 silver, or 15 bronze.
        // Lock the player row so simultaneous event finalizations cannot pay the same batch twice.
        await client.query('SELECT id FROM users WHERE id=$1 FOR UPDATE',[item.user_id]);
        const medalTotals=await client.query(`
          SELECT COUNT(*) FILTER (WHERE final_position=1)::int AS gold,
                 COUNT(*) FILTER (WHERE final_position=2)::int AS silver,
                 COUNT(*) FILTER (WHERE final_position=3)::int AS bronze
          FROM event_registrations WHERE user_id=$1 AND final_position BETWEEN 1 AND 3
        `,[item.user_id]);
        const totals=medalTotals.rows[0]||{gold:0,silver:0,bronze:0};
        const milestones=[
          {kind:'gold',threshold:5,count:Number(totals.gold||0)},
          {kind:'silver',threshold:10,count:Number(totals.silver||0)},
          {kind:'bronze',threshold:15,count:Number(totals.bronze||0)}
        ];
        for(const milestone of milestones){
          const earnedBatches=Math.floor(milestone.count/milestone.threshold);
          if(!earnedBatches) continue;
          const paid=await client.query(
            `SELECT COUNT(*)::int AS batches FROM points_transactions
             WHERE user_id=$1 AND reason LIKE $2`,
            [item.user_id,'Medal milestone reward: '+milestone.kind+' batch %']
          );
          const alreadyPaid=Number(paid.rows[0]?.batches||0);
          for(let batch=alreadyPaid+1;batch<=earnedBatches;batch++){
            const reason='Medal milestone reward: '+milestone.kind+' batch '+batch;
            await client.query(
              'INSERT INTO points_transactions (user_id,delta,reason) VALUES ($1,10,$2)',
              [item.user_id,reason]
            );
            const medalNotice=await createNotification(client,item.user_id,{
              type:'medal_milestone_reward',
              title:'Medal milestone reached — 10 ZP earned!',
              body:'Congratulations! You have earned '+milestone.count+' '+milestone.kind+' medals and received 10 ZELOS Points for medal milestone '+batch+'. Keep competing: each new qualifying batch earns another 10 ZP.',
              data:{medal:milestone.kind,medal_count:milestone.count,batch,points_awarded:10},
              dedupeKey:'medal-milestone:'+milestone.kind+':'+batch
            });
            if(medalNotice) pushJobs.push({userId:item.user_id,payload:{
              title:medalNotice.title,body:medalNotice.body,url:'/?notifications',
              tag:'medal-milestone-'+milestone.kind+'-'+batch
            }});
          }
        }
      }
      await client.query("UPDATE events SET status = 'completed', completed_at = NOW(), updated_at = NOW() WHERE id = $1", [event.id]);
      await client.query(
        `INSERT INTO event_records (event_id, record_type, snapshot)
         SELECT e.id, 'final_results', jsonb_build_object(
           'event', jsonb_build_object('id',e.id,'title',e.title,'game_id',e.game_id,'event_type',e.event_type,'reward_type',e.reward_type,'visibility',e.visibility,'max_players',e.max_players,'entry_fee',e.entry_fee,'prize_total',e.prize_total,'prize_details',e.prize_details,'starts_at',e.starts_at,'ends_at',e.ends_at,'completed_at',e.completed_at),
           'players', COALESCE((SELECT jsonb_agg(jsonb_build_object('user_id',er.user_id,'username',u.username,'team_name',er.team_name,'registered_at',er.registered_at,'final_position',er.final_position,'placement_points_awarded',er.placement_points_awarded) ORDER BY er.final_position NULLS LAST,er.registered_at) FROM event_registrations er JOIN users u ON u.id=er.user_id WHERE er.event_id=e.id),'[]'::jsonb),
           'matches', COALESCE((SELECT jsonb_agg(to_jsonb(m) ORDER BY m.round_number,m.match_order) FROM matches m WHERE m.event_id=e.id),'[]'::jsonb),
           'captured_at', NOW()) FROM events e WHERE e.id=$1`, [event.id]);
      return { participants_awarded:normalized.length, push_jobs:pushJobs };
    });
    await Promise.all((result.push_jobs||[]).map(job=>deliverPush(job.userId,job.payload).catch(()=>null)));
    return res.json({ ok: true, participants_awarded: result.participants_awarded, scoring: { first: 5, second: 3, third: 2, fourth_and_below: 0 } });
  } catch (err) {
    const map = {
      NOT_FOUND: [404, 'Event not found.'],
      FORBIDDEN: [403, 'Only the event host or an administrator can finalize placements.'],
      EVENT_NOT_ENDED: [409, 'Placements can only be finalized after the event end time.'],
      ALREADY_AWARDED: [409, 'Placement rewards have already been issued for this event.'],
      INVALID_PARTICIPANT: [400, 'A listed user is not registered in this event.'],
    };
    const [status, message] = map[err.message] || [500, 'Could not finalize tournament placements.'];
    return res.status(status).json({ error: message });
  }
});

async function ensureCapacityStarted(eventId) {
  const jobs = await withTransaction(async client => {
    const locked = await client.query('SELECT * FROM events WHERE id=$1 FOR UPDATE', [eventId]);
    const event = locked.rows[0];
    if (!event || event.status !== 'open') return [];
    const count = await client.query("SELECT COUNT(*)::int AS total FROM event_registrations WHERE event_id=$1 AND status='registered'", [event.id]);
    const registeredCount = Number(count.rows[0]?.total || 0);
    // Never close registration or start fixtures on a clock. Capacity is the only
    // registration close trigger; scheduled start is retained as event metadata.
    if (registeredCount < Number(event.max_players || 0)) return [];
    if (registeredCount < 2 || (Number(event.guaranteed_prize_pool || 0) > 0 && !event.escrow_funded)) return [];
    const existing = await client.query('SELECT COUNT(*)::int AS total FROM matches WHERE event_id=$1', [event.id]);
    if (Number(existing.rows[0]?.total || 0) === 0) {
      const registrations = await client.query("SELECT user_id FROM event_registrations WHERE event_id=$1 AND status='registered' ORDER BY registered_at ASC", [event.id]);
      const playerIds = registrations.rows.map(row => row.user_id);
      const fixtures = event.event_type === 'league' ? generateLeagueFixtures(playerIds) : generateKnockoutBracket(playerIds).fixtures;
      const deadlines = new Map((Array.isArray(event.round_submission_deadlines) ? event.round_submission_deadlines : []).map(item => [Number(item.round_number), item.deadline_at]));
      for (const fixture of fixtures) {
        await client.query(`INSERT INTO matches (event_id,round_number,match_order,player_a_id,player_b_id,winner_id,status,submission_deadline)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
          [event.id,fixture.round_number,fixture.match_order,fixture.player_a_id,fixture.player_b_id,fixture.winner_id||null,fixture.status,deadlines.get(Number(fixture.round_number)) || fixture.submission_deadline || null]);
      }
    }
    await client.query("UPDATE events SET status='live', actual_started_at=COALESCE(actual_started_at,NOW()), updated_at=NOW() WHERE id=$1", [event.id]);
    const recipients = await client.query(`SELECT user_id FROM event_registrations WHERE event_id=$1 AND status='registered'
      UNION SELECT user_id FROM event_spectators WHERE event_id=$1 UNION SELECT $2::uuid`, [event.id,event.host_id]);
    const pushJobs=[];
    for (const row of recipients.rows) {
      const notice=await createNotification(client,row.user_id,{type:'tournament_started',title:'Tournament started',
        body:event.title+' is now live. Open the tournament to follow its matches.',data:{event_id:event.id},
        dedupeKey:'tournament-started:'+event.id});
      pushJobs.push({userId:row.user_id,payload:{title:notice.title,body:notice.body,url:'/?event='+event.id,tag:'event-'+event.id}});
    }
    return pushJobs;
  });
  await Promise.all(jobs.map(job=>deliverPush(job.userId,job.payload).catch(()=>null)));
  return jobs.length>0;
}

export async function processScheduledTournamentStarts() {
  const due=await query(`SELECT e.id FROM events e WHERE e.status='open'
    AND e.starts_at<=NOW()
    AND (SELECT COUNT(*) FROM event_registrations r WHERE r.event_id=e.id AND r.status='registered')>=e.max_players
    ORDER BY e.starts_at ASC LIMIT 100`);
  let started=0;
  for(const row of due.rows) {
    try { if(await ensureCapacityStarted(row.id)) started+=1; }
    catch(error) { console.error('Scheduled tournament start failed:',row.id,error?.message||error); }
  }
  return {checked:due.rows.length,started};
}


router.get('/:id/spectate-status', requireAuth, async (req,res) => {
  try {
    const found=await query(`SELECT e.visibility,e.status,
      EXISTS(SELECT 1 FROM event_spectators s WHERE s.event_id=e.id AND s.user_id=$2) AS is_spectating,
      (SELECT COUNT(*)::int FROM event_spectators s2 WHERE s2.event_id=e.id) AS spectator_count
      FROM events e WHERE e.id=$1`,[req.params.id,req.user.id]);
    if(!found.rows[0]) return res.status(404).json({error:'Tournament not found.'});
    if(found.rows[0].visibility!=='public') return res.status(403).json({error:'Only public tournaments can be followed as a spectator.'});
    return res.json({is_spectating:found.rows[0].is_spectating,spectator_count:found.rows[0].spectator_count});
  } catch(err) { return res.status(500).json({error:'Could not load spectator status.'}); }
});

router.post('/:id/spectate', requireAuth, async (req,res) => {
  try {
    const result=await withTransaction(async client=>{
      const found=await client.query('SELECT id,visibility,status FROM events WHERE id=$1 FOR UPDATE',[req.params.id]);
      const event=found.rows[0];
      if(!event) throw new Error('NOT_FOUND');
      if(event.visibility!=='public') throw new Error('PRIVATE');
      if(['completed','cancelled','archived'].includes(String(event.status))) throw new Error('ENDED');
      const registered=await client.query("SELECT 1 FROM event_registrations WHERE event_id=$1 AND user_id=$2 AND status='registered'",[event.id,req.user.id]);
      if(registered.rows.length) throw new Error('REGISTERED');
      await client.query('INSERT INTO event_spectators(event_id,user_id) VALUES($1,$2) ON CONFLICT(event_id,user_id) DO NOTHING',[event.id,req.user.id]);
      const count=await client.query('SELECT COUNT(*)::int AS total FROM event_spectators WHERE event_id=$1',[event.id]);
      return {spectator_count:count.rows[0].total};
    });
    return res.status(201).json({ok:true,is_spectating:true,...result});
  } catch(err) {
    const map={NOT_FOUND:[404,'Tournament not found.'],PRIVATE:[403,'Only public tournaments can be followed as a spectator.'],ENDED:[409,'This tournament has ended.'],REGISTERED:[409,'You are already registered as a player in this tournament.']};
    const [code,message]=map[err.message]||[500,'Could not follow tournament.'];
    return res.status(code).json({error:message});
  }
});

router.delete('/:id/spectate', requireAuth, async (req,res) => {
  try {
    await query('DELETE FROM event_spectators WHERE event_id=$1 AND user_id=$2',[req.params.id,req.user.id]);
    const count=await query('SELECT COUNT(*)::int AS total FROM event_spectators WHERE event_id=$1',[req.params.id]);
    return res.json({ok:true,is_spectating:false,spectator_count:count.rows[0].total});
  } catch(err) { return res.status(500).json({error:'Could not unfollow tournament.'}); }
});

router.get('/:id', async (req, res) => {
  try {
    await ensureCapacityStarted(req.params.id);
    const evRes = await query(
      `SELECT e.id, e.host_id, e.game_id, e.title, e.event_type, e.visibility,
              e.image_url, e.max_players, e.entry_fee, e.entry_zp_fee, e.reward_type, e.guaranteed_prize_pool,
              e.escrow_funded, e.registration_deadline, e.starts_at, e.ends_at, e.actual_started_at, e.completed_at,
              e.status, e.replay_saving_enabled, e.replay_price, e.is_featured, e.tier_rank,
              (SELECT COUNT(*)::int FROM event_spectators sp WHERE sp.event_id=e.id) AS spectator_count,
              e.rules_text, e.round_submission_deadlines, e.prize_mode, e.prize_details, e.prize_total,
              g.name AS game_name, g.default_match_format, g.required_player_id_label,
              u.username AS host_username,
              (SELECT es.stream_url FROM event_streams es WHERE es.event_id=e.id AND es.is_live=TRUE ORDER BY es.updated_at DESC LIMIT 1) AS live_stream_url,
              (SELECT es.title FROM event_streams es WHERE es.event_id=e.id AND es.is_live=TRUE ORDER BY es.updated_at DESC LIMIT 1) AS live_stream_title
       FROM events e
       JOIN games g ON g.id = e.game_id
       JOIN users u ON u.id = e.host_id
       WHERE e.id = $1`,
      [req.params.id]
    );
    const ev = evRes.rows[0];
    if (!ev) {
      return res.status(404).json({ error: 'Event not found.' });
    }

    const codeParam = req.query.access_code ? String(req.query.access_code) : '';
    if (ev.visibility === 'private') {
      const fullRes = await query('SELECT access_code, access_code_expires_at FROM events WHERE id = $1', [ev.id]);
      const full = fullRes.rows[0];
      const validCode = isAccessCodeValid({
        code: codeParam,
        expectedCode: full.access_code,
        expiresAt: full.access_code_expires_at,
        eventStatus: ev.status,
      });
      if (!validCode) {
        return res.status(403).json({
          error: 'This event is private. Provide a valid, non-expired access code.',
        });
      }
    }

    const participantsRes = await query(
      `SELECT er.user_id, er.team_name, er.team_logo_url, er.registered_at,
              u.username, u.display_name, u.avatar_url, u.whatsapp_number
       FROM event_registrations er JOIN users u ON u.id = er.user_id
       WHERE er.event_id = $1 AND er.status = 'registered'
       ORDER BY er.registered_at ASC`, [ev.id]
    );
    const matchesRes = await query(
      `SELECT m.id, m.round_number, m.match_order, m.player_a_id, m.player_b_id,
              ua.username AS player_a_username, ub.username AS player_b_username,
              m.score_a, m.score_b, m.winner_id, m.status, m.spectate_url, m.submission_deadline,
              COALESCE((
                SELECT jsonb_agg(jsonb_build_object(
                  'submitted_by', latest.submitted_by,
                  'score_a', latest.claimed_score_a,
                  'score_b', latest.claimed_score_b,
                  'created_at', latest.created_at
                ) ORDER BY latest.created_at ASC)
                FROM (
                  SELECT DISTINCT ON (submitted_by) submitted_by, claimed_score_a, claimed_score_b, created_at
                  FROM match_submissions WHERE match_id=m.id
                  ORDER BY submitted_by, created_at DESC
                ) latest
              ), '[]'::jsonb) AS result_submissions
       FROM matches m LEFT JOIN users ua ON ua.id=m.player_a_id LEFT JOIN users ub ON ub.id=m.player_b_id WHERE m.event_id = $1 ORDER BY m.round_number ASC, m.match_order ASC`,
      [ev.id]
    );

    return res.json({ event: ev, participants: participantsRes.rows, matches: matchesRes.rows });
  } catch (err) {
    return res.status(500).json({ error: 'Failed to load event.', detail: err.message });
  }
});


router.post('/:id/entry-quote', requireAuth, async (req,res) => {
  try {
    const event=await query("SELECT id,reward_type,entry_fee,entry_zp_fee,status,max_players,(SELECT COUNT(*) FROM event_registrations r WHERE r.event_id=events.id AND r.status='registered')::int AS registered_count FROM events WHERE id=$1",[req.params.id]);
    const ev=event.rows[0];
    if(!ev) return res.status(404).json({error:'Tournament not found.'});
    if(ev.reward_type!=='monetary') return res.status(400).json({error:'This tournament does not require cash checkout.'});
    if(ev.status!=='open'||Number(ev.registered_count)>=Number(ev.max_players)) return res.status(409).json({error:'Registration is closed or the tournament is full.'});
    if(req.body?.no_refund_ack!==true) return res.status(400).json({error:'Please acknowledge the monetary entry no-refund policy.'});
    if(!String(req.body?.team_name||'').trim()||String(req.body.team_name).length>64) return res.status(400).json({error:'Enter a valid team name.'});
    if(!/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(String(req.body?.team_logo_url||''))) return res.status(400).json({error:'Upload a valid PNG, JPG or WEBP team logo.'});
    if(String(req.body.team_logo_url).length>2800000) return res.status(413).json({error:'Team logo is too large. Choose an image under 1.3 MB.'});
    const zpBalance=await query('SELECT COALESCE(SUM(delta),0)::int AS balance FROM points_transactions WHERE user_id=$1',[req.user.id]);
    if(Number(zpBalance.rows[0]?.balance||0)<Number(ev.entry_zp_fee||0)) return res.status(402).json({error:'You do not have enough ZP for the additional tournament entry fee.'});
    if(!paymentGateway.isConfigured()) return res.status(503).json({error:'Flutterwave test credentials are not configured. Checkout is not available yet.'});
    const amount=Number(ev.entry_fee);
    if(!Number.isSafeInteger(amount)||amount<=0) return res.status(400).json({error:'This tournament has an invalid cash entry fee.'});
    const quote=await paymentGateway.quoteTransactionFee(amount,'NGN');
    return res.json({provider:'flutterwave',amount_ngn:amount,processing_fee_ngn:quote.fee,total_ngn:quote.total,entry_zp_fee:Number(ev.entry_zp_fee||0),currency:'NGN'});
  } catch(err) { return res.status(400).json({error:err.message||'Could not prepare tournament checkout.'}); }
});

router.post('/:id/entry-checkout', requireAuth, async (req,res) => {
  try {
    const body=req.body||{};
    if(body.no_refund_ack!==true) return res.status(400).json({error:'Please acknowledge the monetary entry no-refund policy.'});
    const eventRes=await query("SELECT e.*,u.email FROM events e JOIN users u ON u.id=$2 WHERE e.id=$1",[req.params.id,req.user.id]);
    const ev=eventRes.rows[0];
    if(!ev) return res.status(404).json({error:'Tournament or account not found.'});
    if(ev.reward_type!=='monetary'||ev.status!=='open') return res.status(409).json({error:'This monetary tournament is not open for registration.'});
    const teamName=String(body.team_name||'').trim(),teamLogo=String(body.team_logo_url||''),whatsapp=String(body.whatsapp_number||'').trim();
    if(!teamName||teamName.length>64) return res.status(400).json({error:'Enter a valid team name.'});
    if(!/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(teamLogo)||teamLogo.length>1800000) return res.status(400).json({error:'Upload a valid team logo under 2 MB.'});
    if(whatsapp&&!/^\+?[0-9][0-9\s().-]{6,24}$/.test(whatsapp)) return res.status(400).json({error:'Enter a valid WhatsApp number.'});
    if(!ev.email) return res.status(400).json({error:'A valid account email is required for checkout.'});
    const zpBalance=await query('SELECT COALESCE(SUM(delta),0)::int AS balance FROM points_transactions WHERE user_id=$1',[req.user.id]);
    if(Number(zpBalance.rows[0]?.balance||0)<Number(ev.entry_zp_fee||0)) return res.status(402).json({error:'You do not have enough ZP for the additional tournament entry fee.'});
    if(!paymentGateway.isConfigured()) return res.status(503).json({error:'Flutterwave test credentials must be configured securely before checkout.'});
    const already=await query("SELECT 1 FROM event_registrations WHERE event_id=$1 AND user_id=$2",[ev.id,req.user.id]);
    if(already.rows.length) return res.status(409).json({error:'You are already registered for this tournament.'});
    const amount=Number(ev.entry_fee);
    if(!Number.isSafeInteger(amount)||amount<=0) return res.status(400).json({error:'Invalid monetary entry fee.'});
    const feeQuote=await paymentGateway.quoteTransactionFee(amount,'NGN');
    const reference='zelos_event_'+crypto.randomUUID().replaceAll('-','');
    const metadata={event_id:ev.id,user_id:req.user.id,team_name:teamName,team_logo_url:teamLogo,whatsapp_number:whatsapp,no_refund_ack:true,expected_total_ngn:feeQuote.total,quoted_fee_ngn:feeQuote.fee,currency:'NGN'};
    const pending=await query("INSERT INTO ledger_transactions (amount,gateway_fee,reference_type,reference_id,gateway_tx_id,status,metadata) VALUES ($1,0,'event_entry',$2,$3,'pending',$4::jsonb) RETURNING id,amount,status,created_at",[amount,ev.id,reference,JSON.stringify(metadata)]);
    try {
      const appUrl=process.env.APP_URL||process.env.APP_ORIGIN||'https://zelos-platform-rebuild.onrender.com';
      const intent=await paymentGateway.createPaymentIntent({amount,currency:'NGN',email:ev.email,callbackUrl:appUrl+'/new-ui/?event_payment_reference='+encodeURIComponent(reference),reference,metadata:{transaction_id:pending.rows[0].id,event_id:ev.id,user_id:req.user.id,purpose:'event_entry',expected_total_ngn:feeQuote.total}});
      return res.status(201).json({transaction:pending.rows[0],gateway_intent:intent,amount_ngn:amount,processing_fee_ngn:feeQuote.fee,total_ngn:feeQuote.total});
    } catch(error) { await query("UPDATE ledger_transactions SET status='failed' WHERE id=$1",[pending.rows[0].id]); throw error; }
  } catch(err) { return res.status(400).json({error:err.message||'Could not initialize Flutterwave checkout.'}); }
});

export async function settleEventEntryPayment(reference,verified) {
  if(!verified||verified.status!=='successful'||verified.currency!=='NGN'||verified.tx_ref!==reference) throw new Error('PAYMENT_NOT_SUCCESSFUL');
  const result=await withTransaction(async client=>{
    const found=await client.query("SELECT * FROM ledger_transactions WHERE gateway_tx_id=$1 AND reference_type='event_entry' FOR UPDATE",[reference]);
    const tx=found.rows[0]; if(!tx) throw new Error('TX_NOT_FOUND');
    if(tx.status==='confirmed') return {alreadyProcessed:true,eventId:tx.reference_id,userId:tx.metadata?.user_id};
    const amount=Number(tx.amount),charged=Number(verified.charged_amount),expected=Number(tx.metadata?.expected_total_ngn);
    if(!Number.isSafeInteger(charged)||!Number.isSafeInteger(expected)||Number(verified.amount)!==amount||charged!==expected||charged<amount) throw new Error('PAYMENT_FEE_NOT_PASSED');
    const userId=tx.metadata?.user_id,eventId=tx.reference_id;
    const evRes=await client.query('SELECT * FROM events WHERE id=$1 FOR UPDATE',[eventId]); const ev=evRes.rows[0];
    if(!ev||ev.reward_type!=='monetary') throw new Error('EVENT_NOT_FOUND');
    if(ev.status!=='open') throw new Error('NOT_OPEN');
    const count=await client.query("SELECT COUNT(*)::int AS total FROM event_registrations WHERE event_id=$1 AND status='registered'",[eventId]);
    if(Number(count.rows[0]?.total||0)>=Number(ev.max_players)) throw new Error('FULL');
    const existing=await client.query("SELECT 1 FROM event_registrations WHERE event_id=$1 AND user_id=$2",[eventId,userId]);
    if(existing.rows.length) throw new Error('ALREADY_REGISTERED');
    const zpFee=Number(ev.entry_zp_fee||0);
    if(zpFee>0){
      await client.query('SELECT id FROM users WHERE id=$1 FOR UPDATE',[userId]);
      const balance=await client.query('SELECT COALESCE(SUM(delta),0)::int AS balance FROM points_transactions WHERE user_id=$1',[userId]);
      if(Number(balance.rows[0]?.balance||0)<zpFee) throw new Error('INSUFFICIENT_ENTRY_ZP');
      await client.query('INSERT INTO points_transactions (user_id,event_id,delta,reason) VALUES ($1,$2,$3,$4)',[userId,eventId,-zpFee,'Monetary tournament entry: '+zpFee+' ZP']);
    }
    const inserted=await client.query("INSERT INTO event_registrations (event_id,user_id,status,team_name,team_logo_url) VALUES ($1,$2,'registered',$3,$4) RETURNING id",[eventId,userId,tx.metadata.team_name,tx.metadata.team_logo_url]);
    if(tx.metadata.whatsapp_number) await client.query('UPDATE users SET whatsapp_number=$1,updated_at=NOW() WHERE id=$2',[tx.metadata.whatsapp_number,userId]);
    const escrow=await client.query("SELECT id FROM ledger_accounts WHERE event_id=$1 AND account_type='prize_escrow' AND currency='NGN' FOR UPDATE",[eventId]);
    let escrowId=escrow.rows[0]?.id;
    if(!escrowId){const created=await client.query("INSERT INTO ledger_accounts (event_id,account_type,currency,balance) VALUES ($1,'prize_escrow','NGN',0) RETURNING id",[eventId]);escrowId=created.rows[0].id;}
    await client.query('UPDATE ledger_accounts SET balance=balance+$1,updated_at=NOW() WHERE id=$2',[amount,escrowId]);
    await client.query("UPDATE ledger_transactions SET status='confirmed',gateway_fee=$2,credit_account_id=$3,metadata=COALESCE(metadata,'{}'::jsonb)||$4::jsonb WHERE id=$1",[tx.id,charged-amount,escrowId,JSON.stringify({customer_total_ngn:charged,flutterwave_fee_ngn:charged-amount,registration_id:inserted.rows[0].id})]);
    return {alreadyProcessed:false,eventId,userId};
  });
  if(!result.alreadyProcessed) await ensureCapacityStarted(result.eventId).catch(err=>console.error('Paid event capacity start failed:',err.message));
  return result;
}

router.post('/:id/register', requireAuth, (req, res, next) => {
  singleImageUpload(req, res, err => err ? res.status(400).json({error:err.message}) : next());
}, async (req, res) => {
  try {
    const whatsappNumber = String(req.body?.whatsapp_number || '').trim();
    if (whatsappNumber && !/^\+?[0-9][0-9\s().-]{6,24}$/.test(whatsappNumber)) return res.status(400).json({error:'Enter a valid WhatsApp number, including country code.'});
    const teamName = String(req.body?.team_name || '').trim();
    if (!teamName || teamName.length > 64) return res.status(400).json({error:'Enter a team name (maximum 64 characters).'});
    if (!req.file?.buffer) return res.status(400).json({error:'Upload your team logo before joining.'});
    const teamLogo = `data:${req.file.mimetype};base64,${req.file.buffer.toString('base64')}`;
    const reg = await withTransaction(async client => {
      const evRes = await client.query('SELECT * FROM events WHERE id = $1 FOR UPDATE',[req.params.id]);
      const ev = evRes.rows[0];
      if (!ev) throw new Error('NOT_FOUND');
      if (ev.status !== 'open') throw new Error('NOT_OPEN');
      if (ev.reward_type === 'monetary' && req.body?.no_refund_ack !== 'true' && req.body?.no_refund_ack !== true) throw new Error('NO_REFUND_ACK');
      if (ev.reward_type === 'monetary') throw new Error('MONETARY_CHECKOUT_REQUIRED');
      if (Number(ev.entry_zp_fee || 0) > 0) {
        await client.query('SELECT id FROM users WHERE id = $1 FOR UPDATE', [req.user.id]);
        const balanceRes = await client.query(
          'SELECT COALESCE(SUM(delta), 0)::int AS balance FROM points_transactions WHERE user_id = $1',
          [req.user.id]
        );
        if (Number(balanceRes.rows[0]?.balance || 0) < Number(ev.entry_zp_fee)) throw new Error('INSUFFICIENT_ENTRY_ZP');
      }
      const countRes = await client.query("SELECT COUNT(*)::int AS cnt FROM event_registrations WHERE event_id=$1 AND status='registered'",[ev.id]);
      if (countRes.rows[0].cnt >= ev.max_players) throw new Error('FULL');
      const inserted = await client.query(
        `INSERT INTO event_registrations (event_id,user_id,status,team_name,team_logo_url)
         VALUES ($1,$2,'registered',$3,$4) ON CONFLICT (event_id,user_id) DO NOTHING RETURNING *`,
        [ev.id,req.user.id,teamName,teamLogo]
      );
      if (whatsappNumber) await client.query('UPDATE users SET whatsapp_number=$1, updated_at=NOW() WHERE id=$2',[whatsappNumber,req.user.id]);
      if (!inserted.rows.length) throw new Error('ALREADY_REGISTERED');
      if (Number(ev.entry_zp_fee || 0) > 0) {
        await client.query(
          'INSERT INTO points_transactions (user_id, event_id, delta, reason) VALUES ($1, $2, $3, $4)',
          [req.user.id, ev.id, -Number(ev.entry_zp_fee), 'Event entry fee: ' + Number(ev.entry_zp_fee) + ' ZP']
        );
      }

      const updatedCount = await client.query(
        "SELECT COUNT(*)::int AS cnt FROM event_registrations WHERE event_id=$1 AND status='registered'",
        [ev.id]
      );
      let autoStarted = false;
      const pushJobs = [];
      if (ev.host_id !== req.user.id) {
        const hostNotice = await createNotification(client,ev.host_id,{
          type:'new_registration',title:'New tournament registration',
          body:teamName+' joined '+ev.title+'.',
          data:{event_id:ev.id,user_id:req.user.id},
          dedupeKey:'registration:'+ev.id+':'+req.user.id
        });
        pushJobs.push({userId:ev.host_id,payload:{title:hostNotice.title,body:hostNotice.body,url:'/?event='+ev.id,tag:'registration-'+ev.id+'-'+req.user.id}});
      }
      if (updatedCount.rows[0].cnt >= ev.max_players) {
        if (Number(ev.guaranteed_prize_pool) === 0 || ev.escrow_funded) {
          const regs = await client.query(
            "SELECT user_id FROM event_registrations WHERE event_id=$1 AND status='registered' ORDER BY registered_at ASC",
            [ev.id]
          );
          const playerIds = regs.rows.map(r => r.user_id);
          const fixtures = ev.event_type === 'league'
            ? generateLeagueFixtures(playerIds)
            : generateKnockoutBracket(playerIds).fixtures;
          const deadlines = new Map((Array.isArray(ev.round_submission_deadlines) ? ev.round_submission_deadlines : [])
            .map(item => [Number(item.round_number), item.deadline_at]));
          for (const fx of fixtures) {
            await client.query(
              `INSERT INTO matches (event_id,round_number,match_order,player_a_id,player_b_id,winner_id,status,submission_deadline)
               VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
              [ev.id,fx.round_number,fx.match_order,fx.player_a_id,fx.player_b_id,fx.winner_id||null,fx.status,
                deadlines.get(Number(fx.round_number)) || fx.submission_deadline || null]
            );
          }
          await client.query(
            "UPDATE events SET status='live', actual_started_at=COALESCE(actual_started_at,NOW()), updated_at=NOW() WHERE id=$1",
            [ev.id]
          );
          const spectatorRows = await client.query('SELECT user_id FROM event_spectators WHERE event_id=$1',[ev.id]);
          const recipients = [...new Set([...playerIds, ...spectatorRows.rows.map(row=>row.user_id), ev.host_id])];
          for (const userId of recipients) {
            const notice = await createNotification(client,userId,{
              type:'tournament_started',
              title:'Tournament started',
              body: ev.title + ' has reached its registration capacity and fixtures are ready.',
              data:{event_id:ev.id},
              dedupeKey:'tournament-started:'+ev.id
            });
            pushJobs.push({userId,payload:{title:notice.title,body:notice.body,url:'/?event='+ev.id,tag:'event-'+ev.id}});
          }
          autoStarted = true;
        } else {
          const notice = await createNotification(client,ev.host_id,{
            type:'escrow_required',
            title:'Tournament is full — escrow required',
            body:ev.title+' has reached its registration capacity. Fund the guaranteed prize pool to start it.',
            data:{event_id:ev.id},
            dedupeKey:'escrow-required:'+ev.id
          });
          pushJobs.push({userId:ev.host_id,payload:{title:notice.title,body:notice.body,url:'/',tag:'escrow-'+ev.id}});
        }
      }
      return { registration:inserted.rows[0], auto_started:autoStarted, push_jobs:pushJobs };
    });
    await Promise.all((reg.push_jobs || []).map(job => deliverPush(job.userId,job.payload).catch(() => null)));
    return res.status(201).json({registration:reg.registration, auto_started:reg.auto_started});
  } catch(err) {
    const map={NOT_FOUND:[404,'Event not found.'],NOT_OPEN:[400,'Event is not open for registration.'],REG_CLOSED:[400,'Registration deadline has passed.'],FULL:[400,'Event has reached maximum player capacity.'],ALREADY_REGISTERED:[409,'You are already registered for this event.'],INSUFFICIENT_ENTRY_ZP:[402,'You do not have enough ZP to enter this event.'],NO_REFUND_ACK:[400,'You must acknowledge the monetary event no-refund policy before entering.'],MONETARY_CHECKOUT_REQUIRED:[503,'Monetary entry checkout is not yet available. No registration or payment was taken.']};
    const [status,message]=map[err.message]||[400,err.message];
    return res.status(status).json({error:message});
  }
});

router.post('/:id/start', requireAuth, async (req, res) => {
  try {
    const result = await withTransaction(async (client) => {
      const evRes = await client.query('SELECT * FROM events WHERE id = $1 FOR UPDATE', [req.params.id]);
      const ev = evRes.rows[0];
      if (!ev) throw new Error('NOT_FOUND');
      if (ev.host_id !== req.user.id && req.user.role !== 'admin') throw new Error('FORBIDDEN');
      if (ev.status !== 'open') throw new Error('ALREADY_STARTED');

      if (Number(ev.guaranteed_prize_pool) > 0 && !ev.escrow_funded) {
        throw new Error('ESCROW_REQUIRED');
      }

      const regs = await client.query(
        "SELECT user_id FROM event_registrations WHERE event_id = $1 AND status = 'registered' ORDER BY registered_at ASC",
        [ev.id]
      );
      const playerIds = regs.rows.map((r) => r.user_id);
      if (playerIds.length < 2) throw new Error('MIN_PLAYERS');

      const fixtures =
        ev.event_type === 'league'
          ? generateLeagueFixtures(playerIds)
          : generateKnockoutBracket(playerIds).fixtures;
      const roundDeadlines = new Map((Array.isArray(ev.round_submission_deadlines) ? ev.round_submission_deadlines : [])
        .map((item) => [Number(item.round_number), item.deadline_at]));

      for (const fx of fixtures) {
        await client.query(
          `INSERT INTO matches (
             event_id, round_number, match_order, player_a_id, player_b_id,
             winner_id, status, submission_deadline
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [
            ev.id,
            fx.round_number,
            fx.match_order,
            fx.player_a_id,
            fx.player_b_id,
            fx.winner_id || null,
            fx.status,
            roundDeadlines.get(Number(fx.round_number)) || fx.submission_deadline || null,
          ]
        );
      }

      const updated = await client.query(
        "UPDATE events SET status = 'live', actual_started_at = COALESCE(actual_started_at,NOW()), updated_at = NOW() WHERE id = $1 RETURNING *",
        [ev.id]
      );
      const pushJobs = [];
      const spectators=await client.query('SELECT user_id FROM event_spectators WHERE event_id=$1',[ev.id]);
      for (const userId of [...new Set([...playerIds,...spectators.rows.map(row=>row.user_id),ev.host_id])]) {
        const notice = await createNotification(client,userId,{
          type:'tournament_started',title:'Tournament started',
          body:ev.title+' is now live. Your fixtures are ready.',
          data:{event_id:ev.id},dedupeKey:'tournament-started:'+ev.id
        });
        pushJobs.push({userId,payload:{title:notice.title,body:notice.body,url:'/?event='+ev.id,tag:'event-'+ev.id}});
      }
      return { event: updated.rows[0], fixtures_created: fixtures.length, push_jobs:pushJobs };
    });

    await Promise.all((result.push_jobs || []).map(job => deliverPush(job.userId,job.payload).catch(() => null)));
    delete result.push_jobs;
    return res.json(result);
  } catch (err) {
    const map = {
      NOT_FOUND: [404, 'Event not found.'],
      FORBIDDEN: [403, 'Only the host or an admin can start this event.'],
      ALREADY_STARTED: [409, 'This event has already started or is no longer open.'],
      ESCROW_REQUIRED: [400, 'Guaranteed prize pool must be funded in escrow before starting.'],
      MIN_PLAYERS: [400, 'At least 2 registered players are required to start.'],
    };
    const [code, msg] = map[err.message] || [400, err.message];
    return res.status(code).json({ error: msg });
  }
});

router.get('/:id/records', requireAuth, async (req,res) => {
  try {
    const access = await query("SELECT e.host_id, EXISTS(SELECT 1 FROM event_registrations er WHERE er.event_id=e.id AND er.user_id=$2) AS is_player FROM events e WHERE e.id=$1",[req.params.id,req.user.id]);
    const row=access.rows[0];
    if(!row) return res.status(404).json({error:'Event not found.'});
    if(row.host_id!==req.user.id && !row.is_player && req.user.role!=='admin') return res.status(403).json({error:'Only the event host, registered players or an administrator can view event records.'});
    const records=await query('SELECT record_type,snapshot,created_at FROM event_records WHERE event_id=$1 ORDER BY created_at DESC',[req.params.id]);
    const participants=await query("SELECT er.user_id,u.username,er.team_name,er.registered_at,er.final_position,er.placement_points_awarded FROM event_registrations er JOIN users u ON u.id=er.user_id WHERE er.event_id=$1 ORDER BY er.final_position NULLS LAST,er.registered_at",[req.params.id]);
    return res.json({records:records.rows,players:participants.rows});
  } catch(err) { return res.status(500).json({error:'Could not load event records.'}); }
});

router.get('/:id/standings', async (req, res) => {
  try {
    const regs = await query(
      "SELECT user_id FROM event_registrations WHERE event_id = $1 AND status = 'registered'",
      [req.params.id]
    );
    const completedMatches = await query(
      "SELECT * FROM matches WHERE event_id = $1 AND status IN ('completed', 'draw')",
      [req.params.id]
    );
    const standings = computeLeagueStandings(
      regs.rows.map((r) => r.user_id),
      completedMatches.rows
    );
    return res.json({ standings });
  } catch (err) {
    return res.status(500).json({ error: 'Failed to compute standings.', detail: err.message });
  }
});

export default router;
