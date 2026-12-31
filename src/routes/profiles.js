import express from 'express';
import bcrypt from 'bcryptjs';
import { env } from '../config/env.js';
import { query, withTransaction } from '../config/db.js';
import { singleImageUpload } from '../middleware/upload.js';
import { requireAuth } from '../middleware/auth.js';

const router = express.Router();

const calculatePlayerRating = ({ wins = 0, losses = 0, draws = 0, medals = {} }) =>
  Math.max(100, 100 + (Number(wins) || 0) * 10 + (Number(draws) || 0) * 3 - (Number(losses) || 0) * 5) +
  (Number(medals.gold) || 0) * 100 + (Number(medals.silver) || 0) * 60 +
  (Number(medals.bronze) || 0) * 30;


// Public profiles expose only leaderboard identity and competitive statistics.
router.get('/:username', async (req, res) => {
  try {
    const cleanUsername = String(req.params.username || '').trim().toLowerCase();
    const userRes = await query(
      `SELECT id, username, display_name, avatar_url, username_color
       FROM users WHERE lower(username) = $1`,
      [cleanUsername]
    );
    const user = userRes.rows[0];
    if (!user) return res.status(404).json({ error: 'Player profile not found.' });
    const statsRes = await query(
      `SELECT ps.game_id, g.name AS game_name, ps.wins, ps.losses, ps.draws,
              ps.points, ps.elo_rating
       FROM player_stats ps LEFT JOIN games g ON g.id=ps.game_id
       WHERE ps.user_id=$1 ORDER BY ps.points DESC,ps.elo_rating DESC`,
      [user.id]
    );
    const overallRes = await query(
      `SELECT COALESCE(SUM(wins),0)::int AS wins,
              COALESCE(SUM(losses),0)::int AS losses,
              COALESCE(SUM(draws),0)::int AS draws,
              COALESCE(SUM(points),0)::int AS points,
              COALESCE(ROUND(AVG(elo_rating)),1200)::int AS elo_rating
       FROM player_stats WHERE user_id=$1`,[user.id]
    );
    const medalsRes = await query(
      `SELECT
         COUNT(*) FILTER (WHERE er.final_position=1)::int AS gold,
         COUNT(*) FILTER (WHERE er.final_position=2)::int AS silver,
         COUNT(*) FILTER (WHERE er.final_position=3)::int AS bronze
       FROM event_registrations er JOIN events e ON e.id=er.event_id
       WHERE er.user_id=$1 AND er.final_position BETWEEN 1 AND 3`,[user.id]
    );
    const gameMedalsRes = await query(
      `SELECT e.game_id,
         COUNT(*) FILTER (WHERE er.final_position=1)::int AS gold,
         COUNT(*) FILTER (WHERE er.final_position=2)::int AS silver,
         COUNT(*) FILTER (WHERE er.final_position=3)::int AS bronze
       FROM event_registrations er JOIN events e ON e.id=er.event_id
       WHERE er.user_id=$1 AND er.final_position BETWEEN 1 AND 3
       GROUP BY e.game_id`,[user.id]
    );
    const medalMap = new Map(gameMedalsRes.rows.map(row=>[Number(row.game_id),row]));
    const rankings = statsRes.rows.map(row=>{
      const medals=medalMap.get(Number(row.game_id))||{gold:0,silver:0,bronze:0};
      const rating=calculatePlayerRating({...row,medals});
      return {...row,medals,trophies:Number(medals.gold||0)+Number(medals.silver||0)+Number(medals.bronze||0),rating,elo_rating:rating};
    }).sort((a,b)=>b.rating-a.rating);
    const overall={...overallRes.rows[0],medals:medalsRes.rows[0]||{gold:0,silver:0,bronze:0}};
    overall.trophies=Number(overall.medals.gold||0)+Number(overall.medals.silver||0)+Number(overall.medals.bronze||0);
    overall.rating=calculatePlayerRating({...overall,medals:overall.medals});
    overall.elo_rating=overall.rating;
    overall.matches=Number(overall.wins||0)+Number(overall.losses||0)+Number(overall.draws||0);
    overall.win_rate=overall.matches?Math.round(Number(overall.wins||0)/overall.matches*100):0;
    const favoritesRes = await query(
      'SELECT g.id,g.name FROM user_favorite_games ufg JOIN games g ON g.id=ufg.game_id WHERE ufg.user_id=$1 ORDER BY g.name',
      [user.id]
    );
    return res.json({profile:user,rankings,overall,favorite_games:favoritesRes.rows});
  } catch (err) {
    return res.status(500).json({ error: 'Failed to load profile.' });
  }
});

router.post('/me/theme', requireAuth, async (req,res) => {
  try {
    const mode = String(req.body?.mode || '');
    const allowedAccents = ['green','grey','pink','purple','blue','yellow'];
    const accents = Array.isArray(req.body?.accents)
      ? [...new Set(req.body.accents.map(value => String(value)))]
      : [];
    if (!['dark','light'].includes(mode) || !accents.length ||
        accents.some(value => !allowedAccents.includes(value))) {
      return res.status(400).json({error:'Choose a valid theme and accent colour palette.'});
    }
    const result = await withTransaction(async client => {
      await client.query('SELECT id FROM users WHERE id=$1 FOR UPDATE',[req.user.id]);
      const balanceRes = await client.query(
        'SELECT COALESCE(SUM(delta),0)::int AS balance FROM points_transactions WHERE user_id=$1',
        [req.user.id]
      );
      const balance = Number(balanceRes.rows[0]?.balance || 0);
      if (balance < 10) return {insufficient:true,balance};
      await client.query(
        "INSERT INTO points_transactions (user_id,delta,reason) VALUES ($1,-10,'Custom theme and accent colours')",
        [req.user.id]
      );
      return {balance:balance-10};
    });
    if (result.insufficient) {
      return res.status(402).json({error:'You need at least 10 ZP to apply a custom theme. Your default theme has not been changed.',zelos_points:result.balance});
    }
    return res.json({ok:true,charged:10,zelos_points:result.balance,message:'Custom theme applied. 10 ZP deducted.'});
  } catch (err) {
    console.error('ZELOS custom theme purchase failed:',err?.message||'Unknown error');
    return res.status(500).json({error:'Could not apply your custom theme. No ZP was deducted.'});
  }
});

router.get('/me/dashboard', requireAuth, async (req,res) => {
  try {
    const [user,stats,points,wallet,income,gameMedals,allMedals,favorites] = await Promise.all([
      query('SELECT id,username,display_name,email,avatar_url,gender,country,phone_number,whatsapp_number,username_color,created_at FROM users WHERE id=$1',[req.user.id]),
      query(`SELECT ps.game_id,g.name AS game_name,ps.wins,ps.losses,ps.draws,ps.points,ps.elo_rating
             FROM player_stats ps LEFT JOIN games g ON g.id=ps.game_id WHERE ps.user_id=$1
             ORDER BY ps.points DESC,ps.elo_rating DESC`,[req.user.id]),
      query('SELECT COALESCE(SUM(delta),0)::int AS zelos_points FROM points_transactions WHERE user_id=$1',[req.user.id]),
      query("SELECT COALESCE(SUM(balance),0)::numeric(18,2) AS balance FROM ledger_accounts WHERE owner_id=$1 AND account_type='user_wallet'",[req.user.id]),
      query(`SELECT COALESCE(SUM(lt.amount),0)::numeric(18,2) AS game_income
             FROM ledger_transactions lt JOIN ledger_accounts la ON la.id=lt.credit_account_id
             WHERE la.owner_id=$1 AND la.account_type='user_wallet' AND lt.status='confirmed' AND lower(lt.reference_type) LIKE '%prize%'`,[req.user.id]),
      query(`SELECT e.game_id,
        COUNT(*) FILTER (WHERE er.final_position=1)::int AS gold,
        COUNT(*) FILTER (WHERE er.final_position=2)::int AS silver,
        COUNT(*) FILTER (WHERE er.final_position=3)::int AS bronze
        FROM event_registrations er JOIN events e ON e.id=er.event_id
        WHERE er.user_id=$1 AND er.final_position BETWEEN 1 AND 3 GROUP BY e.game_id`,[req.user.id]),
      query(`SELECT COUNT(*) FILTER (WHERE er.final_position=1)::int AS gold,
        COUNT(*) FILTER (WHERE er.final_position=2)::int AS silver,
        COUNT(*) FILTER (WHERE er.final_position=3)::int AS bronze
        FROM event_registrations er JOIN events e ON e.id=er.event_id
        WHERE er.user_id=$1 AND er.final_position BETWEEN 1 AND 3`,[req.user.id]),
      query(`SELECT g.id,g.name FROM user_favorite_games ufg
             JOIN games g ON g.id=ufg.game_id WHERE ufg.user_id=$1 ORDER BY g.name`,[req.user.id])
    ]);
    const medalMap=new Map(gameMedals.rows.map(row=>[Number(row.game_id),row]));
    const rankings=stats.rows.map(row=>{
      const medals=medalMap.get(Number(row.game_id))||{gold:0,silver:0,bronze:0};
      const rating=calculatePlayerRating({...row,medals});
      return {...row,medals,trophies:Number(medals.gold||0)+Number(medals.silver||0)+Number(medals.bronze||0),rating,elo_rating:rating};
    }).sort((a,b)=>b.rating-a.rating);
    const overall=rankings.reduce((acc,row)=>({
      wins:acc.wins+Number(row.wins||0),losses:acc.losses+Number(row.losses||0),
      draws:acc.draws+Number(row.draws||0),points:acc.points+Number(row.points||0)
    }),{wins:0,losses:0,draws:0,points:0});
    const medals=allMedals.rows[0]||{gold:0,silver:0,bronze:0};
    const rating=calculatePlayerRating({...overall,medals});
    const matches=overall.wins+overall.losses+overall.draws;
    return res.json({profile:user.rows[0],rankings, favorite_games:favorites.rows,
      overall:{...overall,medals,trophies:Number(medals.gold||0)+Number(medals.silver||0)+Number(medals.bronze||0),rating,elo_rating:rating,matches,win_rate:matches?Math.round(overall.wins/matches*100):0},
      zelos_points:points.rows[0]?.zelos_points||0,wallet_balance:wallet.rows[0]?.balance||'0.00',game_income:income.rows[0]?.game_income||'0.00'});
  } catch (err) {
    console.error('ZELOS profile dashboard failed:',err?.message||'Unknown error');
    return res.status(500).json({error:'Could not load your profile dashboard.'});
  }
});

router.patch('/me', requireAuth, (req, res, next) => {
  singleImageUpload(req, res, (err) => {
    if (err) return res.status(400).json({ error: err.message });
    return next();
  });
}, async (req, res) => {
  try {
    const { username, display_name, avatar_url, favorite_game_ids, current_password, new_password } = req.body || {};
    const uploadedAvatar = req.file ? `data:${req.file.mimetype};base64,${req.file.buffer.toString('base64')}` : null;
    const cleanUsername = username === undefined ? null : String(username).trim();
    const cleanName = display_name === undefined ? null : String(display_name).trim();
    if (cleanUsername !== null && !/^[A-Za-z0-9_]{3,32}$/.test(cleanUsername))
      return res.status(400).json({error:'Username must be 3–32 characters and use only letters, numbers or underscores.'});
    if (cleanName !== null && (!cleanName || cleanName.length > 64))
      return res.status(400).json({error:'Display name must be 1–64 characters.'});
    let gameIds = null;
    if (favorite_game_ids !== undefined) {
      let submitted = favorite_game_ids;
      if (typeof submitted === 'string') { try { submitted = JSON.parse(submitted); } catch { submitted = null; } }
      if (!Array.isArray(submitted)) return res.status(400).json({error:'Choose one or more valid favourite games.'});
      gameIds = [...new Set(submitted.map(id=>Number.parseInt(id,10)).filter(Number.isInteger))].slice(0,20);
      if (!gameIds.length) return res.status(400).json({error:'Choose at least one favourite game.'});
    }
    let passwordHash = null;
    if (new_password) {
      if (!current_password || String(new_password).length < 8 || String(new_password).length > 128)
        return res.status(400).json({error:'Current password and a new password of 8–128 characters are required.'});
      const pwRow = await query('SELECT password_hash FROM users WHERE id=$1',[req.user.id]);
      if (!pwRow.rows[0] || !(await bcrypt.compare(String(current_password),pwRow.rows[0].password_hash)))
        return res.status(401).json({error:'Current password is incorrect.'});
      passwordHash = await bcrypt.hash(String(new_password),env.bcryptRounds);
    }
    const result = await withTransaction(async client => {
      if (gameIds) {
        const valid = await client.query("SELECT id FROM games WHERE id=ANY($1::int[]) AND status='active'",[gameIds]);
        if (valid.rows.length !== gameIds.length) throw new Error('INVALID_GAMES');
      }
      const updates=[],params=[];
      if (cleanUsername !== null) { params.push(cleanUsername); updates.push('username=$'+params.length); }
      if (cleanName !== null) { params.push(cleanName); updates.push('display_name=$'+params.length); }
      if (uploadedAvatar) { params.push(uploadedAvatar); updates.push('avatar_url=$'+params.length); }
      else if (typeof avatar_url === 'string') { params.push(avatar_url.trim()||null); updates.push('avatar_url=$'+params.length); }
      if (passwordHash) { params.push(passwordHash); updates.push('password_hash=$'+params.length); }
      if (updates.length) {
        params.push(req.user.id);
        await client.query('UPDATE users SET '+updates.join(', ')+',updated_at=NOW() WHERE id=$'+params.length,params);
      }
      if (gameIds) {
        await client.query('DELETE FROM user_favorite_games WHERE user_id=$1',[req.user.id]);
        for (const gameId of gameIds) {
          await client.query('INSERT INTO user_favorite_games (user_id,game_id) VALUES ($1,$2)',[req.user.id,gameId]);
          await client.query(`INSERT INTO player_stats (user_id,game_id,wins,losses,draws,points,elo_rating)
            VALUES ($1,$2,0,0,0,0,100) ON CONFLICT DO NOTHING`,[req.user.id,gameId]);
        }
      }
      const updated=await client.query('SELECT id,username,display_name,email,role,avatar_url,unique_player_id,email_verified,username_color FROM users WHERE id=$1',[req.user.id]);
      const favorites=await client.query('SELECT g.id,g.name FROM user_favorite_games ufg JOIN games g ON g.id=ufg.game_id WHERE ufg.user_id=$1 ORDER BY g.name',[req.user.id]);
      return {user:updated.rows[0],favorite_games:favorites.rows};
    });
    return res.json(result);
  } catch (err) {
    if (err.code==='23505') return res.status(409).json({error:'That username is already taken.'});
    if (err.message==='INVALID_GAMES') return res.status(400).json({error:'One or more selected games are unavailable.'});
    console.error('ZELOS profile update failed:',err?.message||'Unknown error');
    return res.status(500).json({error:'Failed to update profile.'});
  }
});

router.delete('/me', requireAuth, async (req,res) => {
  try {
    const confirmation=String(req.body?.username||'').trim();
    if(!confirmation)return res.status(400).json({error:'Enter your username to confirm account deletion.'});
    const account=await query('SELECT username FROM users WHERE id=$1',[req.user.id]);
    if(!account.rows[0]||confirmation!==String(account.rows[0].username||''))
      return res.status(401).json({error:'The username does not match your account.'});
    const blocked=await query(`SELECT
      EXISTS(SELECT 1 FROM events WHERE host_id=$1) AS has_hosted_events,
      EXISTS(SELECT 1 FROM withdrawals WHERE user_id=$1 AND status IN ('pending','approved','flagged')) AS has_open_withdrawals,
      EXISTS(SELECT 1 FROM ledger_accounts la JOIN ledger_transactions lt
        ON lt.debit_account_id=la.id OR lt.credit_account_id=la.id
        WHERE la.owner_id=$1) AS has_ledger_history,
      COALESCE((SELECT SUM(balance) FROM ledger_accounts WHERE owner_id=$1 AND account_type='user_wallet'),0)>0 AS has_balance`,[req.user.id]);
    const b=blocked.rows[0];
    if(b.has_hosted_events||b.has_open_withdrawals||b.has_ledger_history||b.has_balance)
      return res.status(409).json({error:'This account has tournament or financial records that must be safely settled before deletion. Contact ZELOS support.'});
    await withTransaction(async client=>{
      await client.query('DELETE FROM ledger_accounts WHERE owner_id=$1 AND account_type=\'user_wallet\'',[req.user.id]);
      await client.query('DELETE FROM users WHERE id=$1',[req.user.id]);
    });
    return res.json({ok:true,message:'Your account has been deleted.'});
  } catch(err) { return res.status(500).json({error:'Could not delete account.'}); }
});

router.post('/me/complete', requireAuth, (req, res, next) => {
  singleImageUpload(req, res, (err) => {
    if (err) return res.status(400).json({ error: err.message });
    return next();
  });
}, async (req, res) => {
  try {
    const { username, display_name, avatar_url, gender, favorite_game_ids, country, phone_number, whatsapp_number } = req.body || {};
    const cleanUsername = String(username || '').trim();
    const cleanName = String(display_name || '').trim();
    const cleanAvatar = req.file ? `data:${req.file.mimetype};base64,${req.file.buffer.toString('base64')}` : String(avatar_url || '').trim();
    const cleanGender = String(gender || '').trim().toLowerCase();
    let submittedGameIds = favorite_game_ids;
    if (typeof submittedGameIds === 'string') {
      try { submittedGameIds = JSON.parse(submittedGameIds); } catch { submittedGameIds = []; }
    }
    const gameIds = [...new Set((Array.isArray(submittedGameIds) ? submittedGameIds : [])
      .map((id) => Number.parseInt(id, 10)).filter(Number.isInteger))].slice(0, 20);
    if (!/^[A-Za-z0-9_]{3,32}$/.test(cleanUsername) || !cleanName || cleanName.length > 64 ||
        !['female','male','non_binary','prefer_not_to_say'].includes(cleanGender) ||
        (cleanAvatar && !/^https:\/\//i.test(cleanAvatar) && !/^data:image\/(png|jpeg|webp);base64,/i.test(cleanAvatar)) ||
        !String(country || '').trim() || !/^\+?[0-9 ()-]{7,24}$/.test(String(phone_number || '').trim()) ||
        !/^\+?[0-9 ()-]{7,24}$/.test(String(whatsapp_number || '').trim()) || gameIds.length === 0) {
      return res.status(400).json({ error: 'Enter a unique username, name, gender, and at least one favourite game. Profile image is optional.' });
    }
    const result = await withTransaction(async (client) => {
      const current = await client.query('SELECT onboarding_completed FROM users WHERE id = $1 FOR UPDATE', [req.user.id]);
      if (!current.rows[0]) throw new Error('USER_NOT_FOUND');
      const games = await client.query('SELECT id FROM games WHERE id = ANY($1::int[]) AND status = \'active\'', [gameIds]);
      if (games.rows.length !== gameIds.length) throw new Error('INVALID_GAMES');
      const updated = await client.query(
        `UPDATE users SET username = $1, display_name = $2, avatar_url = $3,
           gender = $4, country = $5, phone_number = $6, whatsapp_number = $7,
           onboarding_completed = TRUE, updated_at = NOW()
         WHERE id = $8 RETURNING id, username, display_name, email, avatar_url, gender, country, phone_number, whatsapp_number, username_color, onboarding_completed, role`,
        [cleanUsername, cleanName, cleanAvatar, cleanGender, String(country).trim(), String(phone_number).trim(), String(whatsapp_number).trim(), req.user.id]
      );
      await client.query('DELETE FROM user_favorite_games WHERE user_id = $1', [req.user.id]);
      for (const gameId of gameIds) {
        await client.query('INSERT INTO user_favorite_games (user_id, game_id) VALUES ($1, $2)', [req.user.id, gameId]);
        await client.query(
          `INSERT INTO player_stats (user_id, game_id, wins, losses, draws, points, elo_rating)
           VALUES ($1, $2, 0, 0, 0, 0, 100)
           ON CONFLICT DO NOTHING`,
          [req.user.id, gameId]
        );
      }
      if (!current.rows[0].onboarding_completed) {
        await client.query(
          `INSERT INTO points_transactions (user_id, delta, reason)
           VALUES ($1, 5, 'Welcome bonus: 5 ZP')`,
          [req.user.id]
        );
      }
      return updated.rows[0];
    });
    return res.json({ ok: true, user: result, welcome_points: 5, message: 'Profile completed. Five ZELOS Points have been added.' });
  } catch (err) {
    if (err.code === '23505') return res.status(409).json({ error: 'That username is already taken. Choose another.' });
    if (err.message === 'INVALID_GAMES') return res.status(400).json({ error: 'One or more selected games are unavailable.' });
    console.error('ZELOS profile completion failed:', {
      code: err?.code || null,
      message: err?.message || 'Unknown error',
      detail: err?.detail || null,
      constraint: err?.constraint || null,
      table: err?.table || null,
      column: err?.column || null,
    });
    return res.status(500).json({ error: 'Could not complete your profile. Your details have not been confirmed as saved; please try again.' });
  }
});

router.put('/me/game-ids', requireAuth, async (req, res) => {
  try {
    const { game_id, in_game_id } = req.body || {};
    const gameIdNum = Number.parseInt(game_id, 10);
    const cleanGameId = String(in_game_id || '').trim();

    if (!Number.isInteger(gameIdNum) || !cleanGameId) {
      return res.status(400).json({ error: 'Valid game_id and in_game_id are required.' });
    }

    const gameExists = await query('SELECT id FROM games WHERE id = $1', [gameIdNum]);
    if (gameExists.rows.length === 0) {
      return res.status(404).json({ error: 'Game not found.' });
    }

    const saved = await query(
      `INSERT INTO player_game_ids (user_id, game_id, in_game_id, verified)
       VALUES ($1, $2, $3, FALSE)
       ON CONFLICT (user_id, game_id)
       DO UPDATE SET in_game_id = EXCLUDED.in_game_id, updated_at = NOW()
       RETURNING *`,
      [req.user.id, gameIdNum, cleanGameId]
    );

    return res.json({ linked_game_id: saved.rows[0] });
  } catch (err) {
    return res.status(500).json({ error: 'Failed to save linked game ID.', detail: err.message });
  }
});

router.get('/me/wallet', requireAuth, async (req, res) => {
  try {
    const walletRes = await query(
      `SELECT id, currency, balance
       FROM ledger_accounts
       WHERE owner_id = $1 AND account_type = 'user_wallet'`,
      [req.user.id]
    );

    const pointsRes = await query(
      `SELECT COALESCE(SUM(delta), 0)::int AS zelos_points
       FROM points_transactions WHERE user_id = $1`,
      [req.user.id]
    );

    return res.json({
      wallet: walletRes.rows[0] || { currency: 'BASE', balance: '0.00' },
      zelos_points: pointsRes.rows[0]?.zelos_points ?? 0,
    });
  } catch (err) {
    return res.status(500).json({ error: 'Failed to fetch wallet.', detail: err.message });
  }
});

router.get('/me/notifications', requireAuth, async (req, res) => {
  try {
    const rows = await query(
      `SELECT id, type, title, message, read_at, created_at
       FROM notifications WHERE user_id = $1 ORDER BY created_at DESC LIMIT 50`,
      [req.user.id]
    );
    return res.json({ notifications: rows.rows });
  } catch (err) {
    return res.status(500).json({ error: 'Failed to fetch notifications.', detail: err.message });
  }
});

export default router;
+params.length); }
      else if (typeof avatar_url === 'string') { params.push(avatar_url.trim()||null); updates.push('avatar_url=
      if (passwordHash) { params.push(passwordHash); updates.push('password_hash=$'+params.length); }
      if (updates.length) {
        params.push(req.user.id);
        await client.query('UPDATE users SET '+updates.join(', ')+',updated_at=NOW() WHERE id=$'+params.length,params);
      }
      if (gameIds) {
        await client.query('DELETE FROM user_favorite_games WHERE user_id=$1',[req.user.id]);
        for (const gameId of gameIds) {
          await client.query('INSERT INTO user_favorite_games (user_id,game_id) VALUES ($1,$2)',[req.user.id,gameId]);
          await client.query(`INSERT INTO player_stats (user_id,game_id,wins,losses,draws,points,elo_rating)
            VALUES ($1,$2,0,0,0,0,100) ON CONFLICT DO NOTHING`,[req.user.id,gameId]);
        }
      }
      const updated=await client.query('SELECT id,username,display_name,email,role,avatar_url,unique_player_id,email_verified,username_color FROM users WHERE id=$1',[req.user.id]);
      const favorites=await client.query('SELECT g.id,g.name FROM user_favorite_games ufg JOIN games g ON g.id=ufg.game_id WHERE ufg.user_id=$1 ORDER BY g.name',[req.user.id]);
      return {user:updated.rows[0],favorite_games:favorites.rows};
    });
    return res.json(result);
  } catch (err) {
    if (err.code==='23505') return res.status(409).json({error:'That username is already taken.'});
    if (err.message==='INVALID_GAMES') return res.status(400).json({error:'One or more selected games are unavailable.'});
    console.error('ZELOS profile update failed:',err?.message||'Unknown error');
    return res.status(500).json({error:'Failed to update profile.'});
  }
});

router.delete('/me', requireAuth, async (req,res) => {
  try {
    const confirmation=String(req.body?.username||'').trim();
    if(!confirmation)return res.status(400).json({error:'Enter your username to confirm account deletion.'});
    const account=await query('SELECT username FROM users WHERE id=$1',[req.user.id]);
    if(!account.rows[0]||confirmation!==String(account.rows[0].username||''))
      return res.status(401).json({error:'The username does not match your account.'});
    const blocked=await query(`SELECT
      EXISTS(SELECT 1 FROM events WHERE host_id=$1) AS has_hosted_events,
      EXISTS(SELECT 1 FROM withdrawals WHERE user_id=$1 AND status IN ('pending','approved','flagged')) AS has_open_withdrawals,
      EXISTS(SELECT 1 FROM ledger_accounts la JOIN ledger_transactions lt
        ON lt.debit_account_id=la.id OR lt.credit_account_id=la.id
        WHERE la.owner_id=$1) AS has_ledger_history,
      COALESCE((SELECT SUM(balance) FROM ledger_accounts WHERE owner_id=$1 AND account_type='user_wallet'),0)>0 AS has_balance`,[req.user.id]);
    const b=blocked.rows[0];
    if(b.has_hosted_events||b.has_open_withdrawals||b.has_ledger_history||b.has_balance)
      return res.status(409).json({error:'This account has tournament or financial records that must be safely settled before deletion. Contact ZELOS support.'});
    await withTransaction(async client=>{
      await client.query('DELETE FROM ledger_accounts WHERE owner_id=$1 AND account_type=\'user_wallet\'',[req.user.id]);
      await client.query('DELETE FROM users WHERE id=$1',[req.user.id]);
    });
    return res.json({ok:true,message:'Your account has been deleted.'});
  } catch(err) { return res.status(500).json({error:'Could not delete account.'}); }
});

router.post('/me/complete', requireAuth, (req, res, next) => {
  singleImageUpload(req, res, (err) => {
    if (err) return res.status(400).json({ error: err.message });
    return next();
  });
}, async (req, res) => {
  try {
    const { username, display_name, avatar_url, gender, favorite_game_ids, country, phone_number, whatsapp_number } = req.body || {};
    const cleanUsername = String(username || '').trim();
    const cleanName = String(display_name || '').trim();
    const cleanAvatar = req.file ? `data:${req.file.mimetype};base64,${req.file.buffer.toString('base64')}` : String(avatar_url || '').trim();
    const cleanGender = String(gender || '').trim().toLowerCase();
    let submittedGameIds = favorite_game_ids;
    if (typeof submittedGameIds === 'string') {
      try { submittedGameIds = JSON.parse(submittedGameIds); } catch { submittedGameIds = []; }
    }
    const gameIds = [...new Set((Array.isArray(submittedGameIds) ? submittedGameIds : [])
      .map((id) => Number.parseInt(id, 10)).filter(Number.isInteger))].slice(0, 20);
    if (!/^[A-Za-z0-9_]{3,32}$/.test(cleanUsername) || !cleanName || cleanName.length > 64 ||
        !['female','male','non_binary','prefer_not_to_say'].includes(cleanGender) ||
        (cleanAvatar && !/^https:\/\//i.test(cleanAvatar) && !/^data:image\/(png|jpeg|webp);base64,/i.test(cleanAvatar)) ||
        !String(country || '').trim() || !/^\+?[0-9 ()-]{7,24}$/.test(String(phone_number || '').trim()) ||
        !/^\+?[0-9 ()-]{7,24}$/.test(String(whatsapp_number || '').trim()) || gameIds.length === 0) {
      return res.status(400).json({ error: 'Enter a unique username, name, gender, and at least one favourite game. Profile image is optional.' });
    }
    const result = await withTransaction(async (client) => {
      const current = await client.query('SELECT onboarding_completed FROM users WHERE id = $1 FOR UPDATE', [req.user.id]);
      if (!current.rows[0]) throw new Error('USER_NOT_FOUND');
      const games = await client.query('SELECT id FROM games WHERE id = ANY($1::int[]) AND status = \'active\'', [gameIds]);
      if (games.rows.length !== gameIds.length) throw new Error('INVALID_GAMES');
      const updated = await client.query(
        `UPDATE users SET username = $1, display_name = $2, avatar_url = $3,
           gender = $4, country = $5, phone_number = $6, whatsapp_number = $7,
           onboarding_completed = TRUE, updated_at = NOW()
         WHERE id = $8 RETURNING id, username, display_name, email, avatar_url, gender, country, phone_number, whatsapp_number, username_color, onboarding_completed, role`,
        [cleanUsername, cleanName, cleanAvatar, cleanGender, String(country).trim(), String(phone_number).trim(), String(whatsapp_number).trim(), req.user.id]
      );
      await client.query('DELETE FROM user_favorite_games WHERE user_id = $1', [req.user.id]);
      for (const gameId of gameIds) {
        await client.query('INSERT INTO user_favorite_games (user_id, game_id) VALUES ($1, $2)', [req.user.id, gameId]);
        await client.query(
          `INSERT INTO player_stats (user_id, game_id, wins, losses, draws, points, elo_rating)
           VALUES ($1, $2, 0, 0, 0, 0, 100)
           ON CONFLICT DO NOTHING`,
          [req.user.id, gameId]
        );
      }
      if (!current.rows[0].onboarding_completed) {
        await client.query(
          `INSERT INTO points_transactions (user_id, delta, reason)
           VALUES ($1, 5, 'Welcome bonus: 5 ZP')`,
          [req.user.id]
        );
      }
      return updated.rows[0];
    });
    return res.json({ ok: true, user: result, welcome_points: 5, message: 'Profile completed. Five ZELOS Points have been added.' });
  } catch (err) {
    if (err.code === '23505') return res.status(409).json({ error: 'That username is already taken. Choose another.' });
    if (err.message === 'INVALID_GAMES') return res.status(400).json({ error: 'One or more selected games are unavailable.' });
    console.error('ZELOS profile completion failed:', {
      code: err?.code || null,
      message: err?.message || 'Unknown error',
      detail: err?.detail || null,
      constraint: err?.constraint || null,
      table: err?.table || null,
      column: err?.column || null,
    });
    return res.status(500).json({ error: 'Could not complete your profile. Your details have not been confirmed as saved; please try again.' });
  }
});

router.put('/me/game-ids', requireAuth, async (req, res) => {
  try {
    const { game_id, in_game_id } = req.body || {};
    const gameIdNum = Number.parseInt(game_id, 10);
    const cleanGameId = String(in_game_id || '').trim();

    if (!Number.isInteger(gameIdNum) || !cleanGameId) {
      return res.status(400).json({ error: 'Valid game_id and in_game_id are required.' });
    }

    const gameExists = await query('SELECT id FROM games WHERE id = $1', [gameIdNum]);
    if (gameExists.rows.length === 0) {
      return res.status(404).json({ error: 'Game not found.' });
    }

    const saved = await query(
      `INSERT INTO player_game_ids (user_id, game_id, in_game_id, verified)
       VALUES ($1, $2, $3, FALSE)
       ON CONFLICT (user_id, game_id)
       DO UPDATE SET in_game_id = EXCLUDED.in_game_id, updated_at = NOW()
       RETURNING *`,
      [req.user.id, gameIdNum, cleanGameId]
    );

    return res.json({ linked_game_id: saved.rows[0] });
  } catch (err) {
    return res.status(500).json({ error: 'Failed to save linked game ID.', detail: err.message });
  }
});

router.get('/me/wallet', requireAuth, async (req, res) => {
  try {
    const walletRes = await query(
      `SELECT id, currency, balance
       FROM ledger_accounts
       WHERE owner_id = $1 AND account_type = 'user_wallet'`,
      [req.user.id]
    );

    const pointsRes = await query(
      `SELECT COALESCE(SUM(delta), 0)::int AS zelos_points
       FROM points_transactions WHERE user_id = $1`,
      [req.user.id]
    );

    return res.json({
      wallet: walletRes.rows[0] || { currency: 'BASE', balance: '0.00' },
      zelos_points: pointsRes.rows[0]?.zelos_points ?? 0,
    });
  } catch (err) {
    return res.status(500).json({ error: 'Failed to fetch wallet.', detail: err.message });
  }
});

router.get('/me/notifications', requireAuth, async (req, res) => {
  try {
    const rows = await query(
      `SELECT id, type, title, message, read_at, created_at
       FROM notifications WHERE user_id = $1 ORDER BY created_at DESC LIMIT 50`,
      [req.user.id]
    );
    return res.json({ notifications: rows.rows });
  } catch (err) {
    return res.status(500).json({ error: 'Failed to fetch notifications.', detail: err.message });
  }
});

export default router;
+params.length); }
      if (passwordHash) { params.push(passwordHash); updates.push('password_hash=$'+params.length); }
      if (updates.length) {
        params.push(req.user.id);
        await client.query('UPDATE users SET '+updates.join(', ')+',updated_at=NOW() WHERE id=$'+params.length,params);
      }
      if (gameIds) {
        await client.query('DELETE FROM user_favorite_games WHERE user_id=$1',[req.user.id]);
        for (const gameId of gameIds) {
          await client.query('INSERT INTO user_favorite_games (user_id,game_id) VALUES ($1,$2)',[req.user.id,gameId]);
          await client.query(`INSERT INTO player_stats (user_id,game_id,wins,losses,draws,points,elo_rating)
            VALUES ($1,$2,0,0,0,0,100) ON CONFLICT DO NOTHING`,[req.user.id,gameId]);
        }
      }
      const updated=await client.query('SELECT id,username,display_name,email,role,avatar_url,unique_player_id,email_verified,username_color FROM users WHERE id=$1',[req.user.id]);
      const favorites=await client.query('SELECT g.id,g.name FROM user_favorite_games ufg JOIN games g ON g.id=ufg.game_id WHERE ufg.user_id=$1 ORDER BY g.name',[req.user.id]);
      return {user:updated.rows[0],favorite_games:favorites.rows};
    });
    return res.json(result);
  } catch (err) {
    if (err.code==='23505') return res.status(409).json({error:'That username is already taken.'});
    if (err.message==='INVALID_GAMES') return res.status(400).json({error:'One or more selected games are unavailable.'});
    console.error('ZELOS profile update failed:',err?.message||'Unknown error');
    return res.status(500).json({error:'Failed to update profile.'});
  }
});

router.delete('/me', requireAuth, async (req,res) => {
  try {
    const confirmation=String(req.body?.username||'').trim();
    if(!confirmation)return res.status(400).json({error:'Enter your username to confirm account deletion.'});
    const account=await query('SELECT username FROM users WHERE id=$1',[req.user.id]);
    if(!account.rows[0]||confirmation!==String(account.rows[0].username||''))
      return res.status(401).json({error:'The username does not match your account.'});
    const blocked=await query(`SELECT
      EXISTS(SELECT 1 FROM events WHERE host_id=$1) AS has_hosted_events,
      EXISTS(SELECT 1 FROM withdrawals WHERE user_id=$1 AND status IN ('pending','approved','flagged')) AS has_open_withdrawals,
      EXISTS(SELECT 1 FROM ledger_accounts la JOIN ledger_transactions lt
        ON lt.debit_account_id=la.id OR lt.credit_account_id=la.id
        WHERE la.owner_id=$1) AS has_ledger_history,
      COALESCE((SELECT SUM(balance) FROM ledger_accounts WHERE owner_id=$1 AND account_type='user_wallet'),0)>0 AS has_balance`,[req.user.id]);
    const b=blocked.rows[0];
    if(b.has_hosted_events||b.has_open_withdrawals||b.has_ledger_history||b.has_balance)
      return res.status(409).json({error:'This account has tournament or financial records that must be safely settled before deletion. Contact ZELOS support.'});
    await withTransaction(async client=>{
      await client.query('DELETE FROM ledger_accounts WHERE owner_id=$1 AND account_type=\'user_wallet\'',[req.user.id]);
      await client.query('DELETE FROM users WHERE id=$1',[req.user.id]);
    });
    return res.json({ok:true,message:'Your account has been deleted.'});
  } catch(err) { return res.status(500).json({error:'Could not delete account.'}); }
});

router.post('/me/complete', requireAuth, (req, res, next) => {
  singleImageUpload(req, res, (err) => {
    if (err) return res.status(400).json({ error: err.message });
    return next();
  });
}, async (req, res) => {
  try {
    const { username, display_name, avatar_url, gender, favorite_game_ids, country, phone_number, whatsapp_number } = req.body || {};
    const cleanUsername = String(username || '').trim();
    const cleanName = String(display_name || '').trim();
    const cleanAvatar = req.file ? `data:${req.file.mimetype};base64,${req.file.buffer.toString('base64')}` : String(avatar_url || '').trim();
    const cleanGender = String(gender || '').trim().toLowerCase();
    let submittedGameIds = favorite_game_ids;
    if (typeof submittedGameIds === 'string') {
      try { submittedGameIds = JSON.parse(submittedGameIds); } catch { submittedGameIds = []; }
    }
    const gameIds = [...new Set((Array.isArray(submittedGameIds) ? submittedGameIds : [])
      .map((id) => Number.parseInt(id, 10)).filter(Number.isInteger))].slice(0, 20);
    if (!/^[A-Za-z0-9_]{3,32}$/.test(cleanUsername) || !cleanName || cleanName.length > 64 ||
        !['female','male','non_binary','prefer_not_to_say'].includes(cleanGender) ||
        (cleanAvatar && !/^https:\/\//i.test(cleanAvatar) && !/^data:image\/(png|jpeg|webp);base64,/i.test(cleanAvatar)) ||
        !String(country || '').trim() || !/^\+?[0-9 ()-]{7,24}$/.test(String(phone_number || '').trim()) ||
        !/^\+?[0-9 ()-]{7,24}$/.test(String(whatsapp_number || '').trim()) || gameIds.length === 0) {
      return res.status(400).json({ error: 'Enter a unique username, name, gender, and at least one favourite game. Profile image is optional.' });
    }
    const result = await withTransaction(async (client) => {
      const current = await client.query('SELECT onboarding_completed FROM users WHERE id = $1 FOR UPDATE', [req.user.id]);
      if (!current.rows[0]) throw new Error('USER_NOT_FOUND');
      const games = await client.query('SELECT id FROM games WHERE id = ANY($1::int[]) AND status = \'active\'', [gameIds]);
      if (games.rows.length !== gameIds.length) throw new Error('INVALID_GAMES');
      const updated = await client.query(
        `UPDATE users SET username = $1, display_name = $2, avatar_url = $3,
           gender = $4, country = $5, phone_number = $6, whatsapp_number = $7,
           onboarding_completed = TRUE, updated_at = NOW()
         WHERE id = $8 RETURNING id, username, display_name, email, avatar_url, gender, country, phone_number, whatsapp_number, username_color, onboarding_completed, role`,
        [cleanUsername, cleanName, cleanAvatar, cleanGender, String(country).trim(), String(phone_number).trim(), String(whatsapp_number).trim(), req.user.id]
      );
      await client.query('DELETE FROM user_favorite_games WHERE user_id = $1', [req.user.id]);
      for (const gameId of gameIds) {
        await client.query('INSERT INTO user_favorite_games (user_id, game_id) VALUES ($1, $2)', [req.user.id, gameId]);
        await client.query(
          `INSERT INTO player_stats (user_id, game_id, wins, losses, draws, points, elo_rating)
           VALUES ($1, $2, 0, 0, 0, 0, 100)
           ON CONFLICT DO NOTHING`,
          [req.user.id, gameId]
        );
      }
      if (!current.rows[0].onboarding_completed) {
        await client.query(
          `INSERT INTO points_transactions (user_id, delta, reason)
           VALUES ($1, 5, 'Welcome bonus: 5 ZP')`,
          [req.user.id]
        );
      }
      return updated.rows[0];
    });
    return res.json({ ok: true, user: result, welcome_points: 5, message: 'Profile completed. Five ZELOS Points have been added.' });
  } catch (err) {
    if (err.code === '23505') return res.status(409).json({ error: 'That username is already taken. Choose another.' });
    if (err.message === 'INVALID_GAMES') return res.status(400).json({ error: 'One or more selected games are unavailable.' });
    console.error('ZELOS profile completion failed:', {
      code: err?.code || null,
      message: err?.message || 'Unknown error',
      detail: err?.detail || null,
      constraint: err?.constraint || null,
      table: err?.table || null,
      column: err?.column || null,
    });
    return res.status(500).json({ error: 'Could not complete your profile. Your details have not been confirmed as saved; please try again.' });
  }
});

router.put('/me/game-ids', requireAuth, async (req, res) => {
  try {
    const { game_id, in_game_id } = req.body || {};
    const gameIdNum = Number.parseInt(game_id, 10);
    const cleanGameId = String(in_game_id || '').trim();

    if (!Number.isInteger(gameIdNum) || !cleanGameId) {
      return res.status(400).json({ error: 'Valid game_id and in_game_id are required.' });
    }

    const gameExists = await query('SELECT id FROM games WHERE id = $1', [gameIdNum]);
    if (gameExists.rows.length === 0) {
      return res.status(404).json({ error: 'Game not found.' });
    }

    const saved = await query(
      `INSERT INTO player_game_ids (user_id, game_id, in_game_id, verified)
       VALUES ($1, $2, $3, FALSE)
       ON CONFLICT (user_id, game_id)
       DO UPDATE SET in_game_id = EXCLUDED.in_game_id, updated_at = NOW()
       RETURNING *`,
      [req.user.id, gameIdNum, cleanGameId]
    );

    return res.json({ linked_game_id: saved.rows[0] });
  } catch (err) {
    return res.status(500).json({ error: 'Failed to save linked game ID.', detail: err.message });
  }
});

router.get('/me/wallet', requireAuth, async (req, res) => {
  try {
    const walletRes = await query(
      `SELECT id, currency, balance
       FROM ledger_accounts
       WHERE owner_id = $1 AND account_type = 'user_wallet'`,
      [req.user.id]
    );

    const pointsRes = await query(
      `SELECT COALESCE(SUM(delta), 0)::int AS zelos_points
       FROM points_transactions WHERE user_id = $1`,
      [req.user.id]
    );

    return res.json({
      wallet: walletRes.rows[0] || { currency: 'BASE', balance: '0.00' },
      zelos_points: pointsRes.rows[0]?.zelos_points ?? 0,
    });
  } catch (err) {
    return res.status(500).json({ error: 'Failed to fetch wallet.', detail: err.message });
  }
});

router.get('/me/notifications', requireAuth, async (req, res) => {
  try {
    const rows = await query(
      `SELECT id, type, title, message, read_at, created_at
       FROM notifications WHERE user_id = $1 ORDER BY created_at DESC LIMIT 50`,
      [req.user.id]
    );
    return res.json({ notifications: rows.rows });
  } catch (err) {
    return res.status(500).json({ error: 'Failed to fetch notifications.', detail: err.message });
  }
});

export default router;
