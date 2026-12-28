import express from 'express';
import { query } from '../config/db.js';
import { requireAuth } from '../middleware/auth.js';

const router = express.Router();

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

    return res.json({ games: rows.rows, count: rows.rows.length });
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
