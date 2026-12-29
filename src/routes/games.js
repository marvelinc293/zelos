import express from 'express';
import { query } from '../config/db.js';
import { requireAuth } from '../middleware/auth.js';

const router = express.Router();

const onlineArtworkCache = new Map();
const googlePlaySearchCache = new Map();
import gplay from 'google-play-scraper';

function normalizeGameTitle(value) {
  return String(value || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
}

async function getOnlineGameArtwork(name) {
  const key = normalizeGameTitle(name);
  if (onlineArtworkCache.has(key)) return onlineArtworkCache.get(key);
  const promise = (async () => {
    try {
      const search = await gplay.search({ term: String(name), num: 8, country: 'ng', lang: 'en' });
      const candidates = (search || []).filter(item => item.appId && item.title);
      candidates.sort((a,b) => {
        const score = item => {
          const title = normalizeGameTitle(item.title);
          return title === key ? 0 : title.startsWith(key) || key.startsWith(title) ? 1 : 4;
        };
        return score(a)-score(b);
      });
      const best = candidates[0];
      if (best && (normalizeGameTitle(best.title) === key ||
          normalizeGameTitle(best.title).startsWith(key) ||
          key.startsWith(normalizeGameTitle(best.title)))) {
        const details = await gplay.app({ appId: best.appId, country: 'ng', lang: 'en' });
        const cover = details.headerImage || details.screenshots?.[0] || details.icon;
        if (cover && /^https:\/\//i.test(cover)) {
          return { cover, icon: details.icon || cover, screenshots: details.screenshots || [], source: details.url || best.appId };
        }
      }
    } catch (error) {
      console.warn('Google Play artwork lookup failed for', name, error?.message || error);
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
      const found = await query("SELECT name FROM games WHERE slug=$1 AND status='active'", [req.params.slug]);
      if (!found.rows[0]) return res.status(404).type('text/plain').send('Game artwork not found');
      const title = esc(found.rows[0].name);
      const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 720 420"><defs><linearGradient id="g" x2="1" y2="1"><stop stop-color="#38245f"/><stop offset=".55" stop-color="#182b45"/><stop offset="1" stop-color="#07111d"/></linearGradient><radialGradient id="r"><stop stop-color="#a78bfa" stop-opacity=".55"/><stop offset="1" stop-color="#a78bfa" stop-opacity="0"/></radialGradient></defs><rect width="720" height="420" fill="url(#g)"/><circle cx="560" cy="100" r="260" fill="url(#r)"/><path d="M0 330L720 150V420H0Z" fill="#07111d" opacity=".78"/><path d="M0 285L720 105" stroke="#a3ff12" stroke-opacity=".35" stroke-width="3"/><text x="38" y="190" font-size="34" font-family="Arial,sans-serif" font-weight="800" fill="#fff">' + title + '</text><text x="40" y="225" font-size="14" font-family="Arial,sans-serif" letter-spacing="3" fill="#c4b5fd">ZELOS GAME ARENA</text></svg>';
      res.set('Cache-Control', 'public, max-age=3600').type('image/svg+xml').send(svg);
    } catch { res.status(500).type('text/plain').send('Artwork unavailable'); }
  };
  try {
    const found = await query("SELECT name FROM games WHERE slug=$1 AND status='active'", [req.params.slug]);
    const game = found.rows[0];
    if (!game) return res.status(404).type('text/plain').send('Game artwork not found');
    const artwork = await getOnlineGameArtwork(game.name);
    const imageUrl = req.query.type === 'logo' ? artwork?.icon : artwork?.cover;
    if (!imageUrl || !/^https:\/\/(?:upload\.wikimedia\.org|play-lh\.googleusercontent\.com)\//i.test(imageUrl)) return sendFallback();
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

    const games=rows.rows.map(game=>({...game,icon_asset:'/api/games/art/'+encodeURIComponent(game.slug)+'?type=logo&v=4',cover_asset:'/api/games/art/'+encodeURIComponent(game.slug)+'?type=cover&v=4'}));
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
