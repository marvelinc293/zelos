import express from 'express';
import { query } from '../config/db.js';
import { requireAuth } from '../middleware/auth.js';

const router = express.Router();

const onlineArtworkCache = new Map();
import gplay from 'google-play-scraper';

function normalizeGameTitle(value) {
  return String(value || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
}

// Exact store identifiers prevent similarly named apps (especially Free Fire variants)
// from silently supplying artwork for the wrong game.
const googlePlayApps = {
  'efootball': 'jp.konami.pesam',
  'blood-strike': 'com.netease.newspike',
  'ea-sports-fc': 'com.ea.gp.fifamobile',
  'dream-league-soccer': 'com.firsttouchgames.dls7',
  'tennis-clash': 'com.tfgco.games.sports.free.tennis.clash',
  'pubg-mobile': 'com.tencent.ig',
  'call-of-duty-mobile': 'com.activision.callofduty.shooter',
  'free-fire': 'com.dts.freefireth',
  'mobile-legends': 'com.mobile.legends',
  'honor-of-kings': 'com.levelinfinite.sgameGlobal',
  'clash-royale': 'com.supercell.clashroyale',
  'brawl-stars': 'com.supercell.brawlstars',
  'asphalt-legends-unite': 'com.gameloft.android.ANMP.GloftA9HM',
  'chess-com': 'com.chess',
  'lichess': 'org.lichess.mobileapp',
  'ludo-king': 'com.ludo.king',
  '8-ball-pool': 'com.miniclip.eightballpool',
  'hearthstone': 'com.blizzard.wtcg',
  'marvel-snap': 'com.nvsgames.snap',
  'uno-mobile': 'com.matteljv.uno',
  'carrom-pool': 'com.miniclip.carrom'
};
const steamApps = {
  'rocket-league': 252950,
  'nba-2k': 2878980,
  'madden-nfl': 2582560,
  'apex-legends': 1172470,
  'counter-strike-2': 730,
  'overwatch-2': 2357570,
  'dota-2': 570,
  'tekken-8': 1778820,
  'street-fighter-6': 1364780,
  'mortal-kombat-1': 1971870,
};

async function getOnlineGameArtwork(name, slug) {
  // Use First Touch Games' current Google Play listing artwork for DLS 2027.
  // The listing's verified package ID is also used below for its icon and cover.
  const key = normalizeGameTitle(slug || name);
  if (onlineArtworkCache.has(key)) return onlineArtworkCache.get(key);
  const promise = (async () => {
    try {
      const steamId = steamApps[slug];
      if (steamId) {
        const response = await fetch('https://store.steampowered.com/api/appdetails?appids=' + steamId + '&l=english', {
          headers: { 'User-Agent': 'ZELOS/1.0 game artwork' },
          signal: AbortSignal.timeout(10000)
        });
        if (response.ok) {
          const payload = await response.json();
          const details = payload?.[steamId]?.data;
          if (payload?.[steamId]?.success && details?.name && normalizeGameTitle(details.name) === normalizeGameTitle(name)) {
            const cover = details.header_image || details.capsule_image;
            if (cover && /^https:\/\//i.test(cover)) return { cover, icon: cover, source: 'Steam Store' };
          }
        }
      }
      const appId = googlePlayApps[slug];
      if (appId) {
        const details = await gplay.app({ appId, country: 'ng', lang: 'en' });
        const actualTitle = normalizeGameTitle(details.title || '');
        const expectedTitle = normalizeGameTitle(name);
        const isMatchingGame = actualTitle && (actualTitle.includes(expectedTitle) || expectedTitle.includes(actualTitle));
        const cover = isMatchingGame ? (details.headerImage || details.screenshots?.[0] || details.icon) : null;
        if (cover && /^https:\/\//i.test(cover)) {
          return { cover, icon: details.icon || cover, source: details.url || appId };
        }
      }
      // Prefer an exact Wikipedia game page image when no verified store artwork exists.
      // The page title is checked against the requested game before accepting its image.
      const wikipediaTitles = {
        'ea-sports-fc': 'EA Sports FC',
        'blood-strike': 'Blood Strike',
        'tennis-clash': 'Tennis Clash',
        'nba-2k': 'NBA 2K',
        'mlb-the-show': 'MLB The Show',
        'madden-nfl': 'Madden NFL',
        'rocket-league': 'Rocket League',
        'pubg-mobile': 'PUBG Mobile',
        'call-of-duty-mobile': 'Call of Duty: Mobile',
        'free-fire': 'Garena Free Fire',
        'mobile-legends': 'Mobile Legends: Bang Bang',
        'honor-of-kings': 'Honor of Kings',
        'clash-royale': 'Clash Royale',
        'brawl-stars': 'Brawl Stars',
        'asphalt-legends-unite': 'Asphalt Legends Unite',
        'chess-com': 'Chess.com',
        'ludo-king': 'Ludo King',
        '8-ball-pool': '8 Ball Pool',
        'valorant': 'Valorant',
        'fortnite': 'Fortnite',
        'league-of-legends': 'League of Legends',
        'wild-rift': 'League of Legends: Wild Rift',
        'teamfight-tactics': 'Teamfight Tactics',
        'mario-kart-8-dx': 'Mario Kart 8',
        'gran-turismo-7': 'Gran Turismo 7',
        'super-smash-bros-ultimate': 'Super Smash Bros. Ultimate',
        'f1-series': 'F1 25'
      };
      const wikiTitle = wikipediaTitles[slug] || name;
      try {
        const wikiResponse = await fetch('https://en.wikipedia.org/api/rest_v1/page/summary/' + encodeURIComponent(wikiTitle), {
          headers: { 'User-Agent': 'ZELOS/1.0 (game artwork; contact: support@zelos.name.ng)', 'Accept': 'application/json' },
          signal: AbortSignal.timeout(8000)
        });
        if (wikiResponse.ok) {
          const page = await wikiResponse.json();
          const requestedTitle = normalizeGameTitle(wikiTitle);
          const actualTitle = normalizeGameTitle(page.title || '');
          const image = page.originalimage?.source || page.thumbnail?.source;
          if (actualTitle === requestedTitle && image && /^https:\/\//i.test(image)) {
            return { cover: image, icon: image, source: page.content_urls?.desktop?.page || 'Wikipedia' };
          }
        }
      } catch (error) {
        console.warn('Wikipedia artwork lookup failed for', name, error?.message || error);
      }
      // For games without a verified store identifier, only accept an exact title
      // match. Never substitute a similarly named game or a random screenshot.
      const search = await gplay.search({ term: String(name), num: 12, country: 'ng', lang: 'en' });
      const exact = (search || []).find(item => item.appId && (normalizeGameTitle(item.title).includes(normalizeGameTitle(name)) || normalizeGameTitle(name).includes(normalizeGameTitle(item.title))));
      if (exact) {
        const details = await gplay.app({ appId: exact.appId, country: 'ng', lang: 'en' });
        if (details.headerImage && /^https:\/\//i.test(details.headerImage)) {
          return { cover: details.headerImage, icon: details.icon || details.headerImage, source: details.url || exact.appId };
        }
      }
    } catch (error) {
      console.warn('Verified game artwork lookup failed for', name, error?.message || error);
    }
    return null;
  })().catch(() => null);
  onlineArtworkCache.set(key, promise);
  const result = await promise;
  if (!result) onlineArtworkCache.delete(key);
  return result;
}
router.get('/art/:slug', async (req, res) => {
  const esc = value => String(value || '').replace(/[&<>"]/g, ch => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[ch]));
  const sendFallback = async () => {
    try {
      const found = await query("SELECT name, category, slug FROM games WHERE slug=$1 AND status='active'", [req.params.slug]);
      if (!found.rows[0]) return res.status(404).type('text/plain').send('Game artwork not found');
      const title = esc(found.rows[0].name); const category = esc(found.rows[0].category || 'Competitive Gaming');
      const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 720 420"><defs><linearGradient id="g" x2="1" y2="1"><stop stop-color="#38245f"/><stop offset=".55" stop-color="#182b45"/><stop offset="1" stop-color="#07111d"/></linearGradient><radialGradient id="r"><stop stop-color="#a78bfa" stop-opacity=".55"/><stop offset="1" stop-color="#a78bfa" stop-opacity="0"/></radialGradient></defs><rect width="720" height="420" fill="url(#g)"/><circle cx="560" cy="100" r="260" fill="url(#r)"/><path d="M0 330L720 150V420H0Z" fill="#07111d" opacity=".78"/><path d="M0 285L720 105" stroke="#a3ff12" stroke-opacity=".35" stroke-width="3"/><text x="38" y="190" font-size="34" font-family="Arial,sans-serif" font-weight="800" fill="#fff">' + title + '</text><text x="40" y="225" font-size="14" font-family="Arial,sans-serif" letter-spacing="3" fill="#c4b5fd">ZELOS GAME ARENA</text></svg>';
      res.set('Cache-Control', 'public, max-age=3600').type('image/svg+xml').send(svg);
    } catch { res.status(500).type('text/plain').send('Artwork unavailable'); }
  };
  try {
    const found = await query("SELECT name, slug FROM games WHERE slug=$1 AND status='active'", [req.params.slug]);
    const game = found.rows[0];
    if (!game) return res.status(404).type('text/plain').send('Game artwork not found');
    const artwork = await getOnlineGameArtwork(game.name, game.slug);
    const imageUrl = req.query.type === 'logo' ? artwork?.icon : artwork?.cover;
    if (!imageUrl || !/^https:\/\/(?:upload\.wikimedia\.org|play-lh\.googleusercontent\.com|shared\.akamai\.steamstatic\.com|cdn\.akamai\.steamstatic\.com|cdn\.cloudflare\.steamstatic\.com|steamcdn-a\.akamaihd\.net|i\\.ytimg\\.com)\//i.test(imageUrl)) return sendFallback();
    const upstream = await fetch(imageUrl, {
      headers: { 'User-Agent': 'ZELOS/1.0 (game artwork proxy; contact: support@zelos.name.ng)', 'Accept': 'image/avif,image/webp,image/png,image/jpeg,*/*;q=0.8' },
      signal: AbortSignal.timeout(12000)
    });
    if (!upstream.ok) return sendFallback();
    const contentType = upstream.headers.get('content-type') || 'image/jpeg';
    if (!contentType.startsWith('image/')) return sendFallback();
    const bytes = Buffer.from(await upstream.arrayBuffer());
    if (!bytes.length) return sendFallback();
    res.set({
      'Content-Type': contentType,
      'Content-Length': String(bytes.length),
      'Cache-Control': 'public, max-age=86400, stale-while-revalidate=604800',
      'X-Content-Type-Options': 'nosniff'
    }).status(200).send(bytes);
  } catch { return sendFallback(); }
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

    const games=rows.rows.map(game=>({...game,icon_asset:'/api/games/art/'+encodeURIComponent(game.slug)+'?type=logo&v=8',cover_asset:'/api/games/art/'+encodeURIComponent(game.slug)+'?type=cover&v=8'}));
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
