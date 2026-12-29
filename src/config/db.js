import pg from 'pg';
import { env } from './env.js';

const { Pool } = pg;

if (!env.databaseUrl) {
  console.warn('DATABASE_URL is not set; database queries will fail until configured.');
}

export const pool = new Pool({
  connectionString: env.databaseUrl || undefined,
  connectionTimeoutMillis: 5000,
  statement_timeout: 5000,
  ssl:
    env.nodeEnv === 'production'
      ? { rejectUnauthorized: false }
      : false,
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
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}
