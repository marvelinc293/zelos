import express from 'express';
import { query } from '../config/db.js';
import { requireAuth } from '../middleware/auth.js';

const router = express.Router();

const GOOGLE_PLAY_PACKAGES = {
  'efootball':'jp.konami.pesam',
  'ea-sports-fc':'com.ea.gp.fifamobile',
  'dream-league-soccer':'com.firsttouchgames.dls7',
  'nba-2k':'com.catdaddy.nba2km',
  'rocket-league':'com.Psyonix.RL2D',
  'tennis-clash':'com.tfgco.games.sports.free.tennis.clash',
  'pubg-mobile':'com.tencent.ig',
  'call-of-duty-mobile':'com.activision.callofduty.shooter',
  'free-fire':'com.dts.freefireth',
  'mobile-legends':'com.mobile.legends',
  'wild-rift':'com.riotgames.league.wildrift',
  'honor-of-kings':'com.levelinfinite.sgameGlobal',
  'clash-royale':'com.supercell.clashroyale',
  'brawl-stars':'com.supercell.brawlstars',
  'teamfight-tactics':'com.riotgames.league.teamfighttactics',
  'asphalt-legends-unite':'com.gameloft.android.ANMP.GloftA9HM',
  'chess-com':'com.chess',
  'lichess':'org.lichess.mobileapp',
  'ludo-king':'com.ludo.king',
  '8-ball-pool':'com.miniclip.eightballpool',
  'hearthstone':'com.blizzard.wtcg.hearthstone',
  'marvel-snap':'com.nvsgames.snap',
  'uno-mobile':'com.matteljv.uno',
  'carrom-pool':'com.miniclip.carrom'
};
const playStoreArtworkCache = new Map();

async function getPlayStoreArtwork(slug) {
  if (playStoreArtworkCache.has(slug)) return playStoreArtworkCache.get(slug);
  const packageId = GOOGLE_PLAY_PACKAGES[slug];
  if (!packageId) return null;
  const promise = (async () => {
    const response = await fetch('https://play.google.com/store/apps/details?id=' + encodeURIComponent(packageId) + '&hl=en&gl=NG', {
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; ZELOSGameArtwork/1.0)' },
      signal: AbortSignal.timeout(9000)
    });
    if (!response.ok) return null;
    const html = await response.text();
    const decode = value => value.replace(/&amp;/g, '&').replace(/\\u003d/g, '=').replace(/\\u0026/g, '&');
    const iconMatch = html.match(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)/i)
      || html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:image["']/i);
    const icon = iconMatch ? decode(iconMatch[1]) : null;
    const images = [...new Set((html.match(/https:\/\/play-lh\.googleusercontent\.com\/[A-Za-z0-9_\-=]+/g) || []).map(decode))];
    const landscape = images.map(url => {
      const size = url.match(/=w(\d+)-h(\d+)/);
      return { url, ratio: size ? Number(size[1]) / Number(size[2]) : 0 };
    }).filter(item => item.ratio >= 1.45 && item.ratio <= 2.5 && item.url !== icon)
      .sort((a,b) => Math.abs(a.ratio - 1.9) - Math.abs(b.ratio - 1.9));
    const cover = landscape[0]?.url || images.find(url => url !== icon) || icon;
    return { icon, cover };
  })().catch(() => null);
  playStoreArtworkCache.set(slug, promise);
  const result = await promise;
  if (!result) playStoreArtworkCache.delete(slug);
  return result;
}

router.get('/art/:slug', async (req, res) => {
  try {
    const found = await query('SELECT name, category, slug FROM games WHERE slug=$1 AND status=\'active\'',[req.params.slug]);
    const game = found.rows[0];
    if (!game) return res.status(404).type('text/plain').send('Game artwork not found');
    const artwork = await getPlayStoreArtwork(game.slug);
    const isLogo = req.query.type === 'logo';
    const storeImage = isLogo ? artwork?.icon : artwork?.cover;
    if (storeImage && /^https:\/\/play-lh\.googleusercontent\.com\//.test(storeImage)) {
      res.set('Cache-Control', 'public, max-age=86400').redirect(302, storeImage);
      return;
    }
    const esc = value => String(value || '').replace(/[&<>"]/g, ch => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[ch]));
    const title = esc(game.name);
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 720 420"><rect width="720" height="420" fill="#101722"/><path d="M0 300L720 170V420H0Z" fill="#1c2940"/><text x="40" y="190" font-size="34" font-weight="800" fill="#fff">' + title + '</text><text x="42" y="225" font-size="14" fill="#aab6c8">OFFICIAL GAME ARTWORK NOT AVAILABLE ON GOOGLE PLAY</text></svg>';
    res.set('Cache-Control', 'public, max-age=3600').type('image/svg+xml').send(svg);
  } catch (err) {
    res.status(500).type('text/plain').send('Artwork unavailable');
  }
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

    const games=rows.rows.map(game=>({...game,icon_asset:'/api/games/art/'+encodeURIComponent(game.slug)+'?type=logo&v=2',cover_asset:'/api/games/art/'+encodeURIComponent(game.slug)+'?type=cover&v=2'}));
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
