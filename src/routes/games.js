import express from 'express';
import { query } from '../config/db.js';
import { requireAuth } from '../middleware/auth.js';

const router = express.Router();

router.get('/art/:slug', async (req, res) => {
  try {
    const found = await query('SELECT name, category, slug FROM games WHERE slug=$1 AND status=\'active\'',[req.params.slug]);
    const game=found.rows[0];
    if(!game)return res.status(404).type('text/plain').send('Game artwork not found');
    const esc=value=>String(value||'').replace(/[&<>"]/g,ch=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[ch]));
    const logo=req.query.type==='logo';
    const football=game.slug==='ea-sports-fc'||game.slug==='efootball'||game.slug==='dream-league-soccer';
    const bg=football?'#081b30':game.category.includes('Battle')?'#29151c':game.category.includes('MOBA')?'#17152d':game.category.includes('Racing')?'#15251f':'#182033';
    const accent=football?'#25d9a0':game.category.includes('Battle')?'#ff654f':game.category.includes('MOBA')?'#a78bfa':game.category.includes('Racing')?'#eab308':'#7dd3fc';
    const title=esc(game.name),slug=esc(game.slug.toUpperCase());
    const player=football&&!logo?'<g transform="translate(355 78)"><path d="M-55 70 Q0 38 55 70 L74 205 Q0 232 -74 205Z" fill="#102f52" stroke="#d9eaff" stroke-width="5"/><path d="M-55 70 Q-30 18 0 22 Q30 18 55 70" fill="#f1c6a0"/><path d="M-28 105 L28 105" stroke="#25d9a0" stroke-width="6"/><text x="0" y="166" text-anchor="middle" font-size="56" font-weight="900" fill="#fff">10</text><text x="0" y="194" text-anchor="middle" font-size="15" font-weight="800" letter-spacing="2" fill="#d7eaff">MBAPPÉ</text></g>':'';
    const svg=logo
      ? '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 220 220"><defs><linearGradient id="g" x2="1" y2="1"><stop stop-color="'+accent+'"/><stop offset="1" stop-color="'+bg+'"/></linearGradient></defs><rect width="220" height="220" rx="36" fill="'+bg+'"/><circle cx="110" cy="94" r="66" fill="url(#g)" opacity=".95"/><circle cx="110" cy="94" r="48" fill="none" stroke="#fff" stroke-opacity=".65" stroke-width="3"/><text x="110" y="108" text-anchor="middle" font-size="'+(title.length>14?'23':'34')+'" font-weight="900" fill="#fff">'+title.replace(/&amp;/g,'&amp;')+'</text><text x="110" y="185" text-anchor="middle" font-size="12" letter-spacing="3" font-weight="800" fill="'+accent+'">ZELOS ARENA</text></svg>'
      : '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 720 420"><defs><linearGradient id="bg" x2="1" y2="1"><stop stop-color="'+bg+'"/><stop offset="1" stop-color="#070a12"/></linearGradient><radialGradient id="glow"><stop stop-color="'+accent+'" stop-opacity=".6"/><stop offset="1" stop-color="'+accent+'" stop-opacity="0"/></radialGradient></defs><rect width="720" height="420" fill="url(#bg)"/><circle cx="540" cy="145" r="230" fill="url(#glow)"/><path d="M0 290 Q180 200 360 285 T720 265 V420 H0Z" fill="#050912" opacity=".85"/><path d="M0 320 Q180 245 360 320 T720 300" stroke="'+accent+'" stroke-width="2" opacity=".55" fill="none"/>'+player+'<text x="34" y="54" font-size="13" font-weight="800" letter-spacing="5" fill="'+accent+'">ZELOS GAME ARENA</text><text x="34" y="350" font-size="36" font-weight="900" fill="#fff">'+title+'</text><text x="36" y="380" font-size="12" letter-spacing="4" fill="#d4d9e5">'+slug+'</text></svg>';
    res.set('Cache-Control','public, max-age=86400').type('image/svg+xml').send(svg);
  } catch(err) { res.status(500).type('text/plain').send('Artwork unavailable'); }
});

router.get('/', async (req, res) => {
  try {
    const { category, q } = req.query || {};
    const clauses = ["status = 'active'"];
    const params = [];

    if (category && String(category).trim() && String(category).toLowerCase() !== 'all') {
      params.push(String(category).trim());
      clauses.push(`category = $${params.length}`);
    }

    if (q && String(q).trim()) {
      params.push(`%${String(q).trim()}%`);
      clauses.push(`(name ILIKE $${params.length} OR category ILIKE $${params.length})`);
    }

    const rows = await query(
      `SELECT id, slug, name, category, icon_asset, required_player_id_label,
              default_match_format, verification_instructions, status
       FROM games
       WHERE ${clauses.join(' AND ')}
       ORDER BY id ASC`,
      params
    );

    const games=rows.rows.map(game=>({...game,icon_asset:'/api/games/art/'+encodeURIComponent(game.slug)+'?type=logo',cover_asset:'/api/games/art/'+encodeURIComponent(game.slug)+'?type=cover'}));
    return res.json({ games, count: games.length });
  } catch (err) {
    return res.status(500).json({ error: 'Failed to load games catalog.', detail: err.message });
  }
});

router.post('/suggest', requireAuth, async (req, res) => {
  try {
    const {
      name,
      category,
      required_player_id_label,
      default_match_format,
      verification_instructions,
    } = req.body || {};

    const cleanName = String(name || '').trim();
    const slug = cleanName
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '');

    if (!cleanName || !slug || !category || !required_player_id_label || !default_match_format) {
      return res.status(400).json({
        error: 'Game name, category, required player ID label, and default match format are required.',
      });
    }

    const inserted = await query(
      `INSERT INTO games (
         slug, name, category, icon_asset, required_player_id_label,
         default_match_format, verification_instructions, status, submitted_by_user_id
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, 'pending_approval', $8)
       RETURNING *`,
      [
        slug,
        cleanName,
        String(category).trim(),
        `/assets/games/${slug}.svg`,
        String(required_player_id_label).trim(),
        default_match_format,
        String(verification_instructions || 'Verify match score and result screen.').trim(),
        req.user.id,
      ]
    );

    return res.status(201).json({
      game: inserted.rows[0],
      message: 'Game submitted for administrator approval.',
    });
  } catch (err) {
    return res.status(500).json({ error: 'Failed to submit game suggestion.', detail: err.message });
  }
});

export default router;
