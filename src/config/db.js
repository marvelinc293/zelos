import pg from 'pg';
import { env } from './env.js';

const { Pool } = pg;

if (!env.databaseUrl) {
  console.warn('DATABASE_URL is not set; database queries will fail until configured.');
}

// Keep this process below Supabase's 15-connection session pool ceiling.
 // DB_POOL_MAX can be tuned per Render instance; default 5 leaves headroom
 // for other services and administrative connections.
export const pool = new Pool({
  connectionString: env.databaseUrl || undefined,
  max: env.databasePoolMax,
  min: 0,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 5000,
  statement_timeout: 5000,
  keepAlive: true,
  ssl:
    env.nodeEnv === 'production'
      ? { rejectUnauthorized: false }
      : false,
});

pool.on('error', err => {
  console.error('ZELOS idle database client error:', err?.code || err?.message || err);
});

export async function query(text, params = []) {
  return pool.query(text, params);
}

export async function withTransaction(callback) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await callback(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch (rollbackError) {
      console.error('ZELOS transaction rollback failed:', rollbackError?.code || rollbackError?.message || rollbackError);
    }
    throw err;
  } finally {
    client.release();
  }
}
