import express from 'express';
import cors from 'cors';
import path from 'path';
import { fileURLToPath } from 'url';
import { env } from './config/env.js';
import { query } from './config/db.js';
import authRoutes from './routes/auth.js';
import profileRoutes from './routes/profiles.js';
import gameRoutes from './routes/games.js';
import eventRoutes from './routes/events.js';
import matchRoutes from './routes/matches.js';
import pointsAndPaymentsRoutes from './routes/pointsAndPayments.js';
import withdrawalRoutes from './routes/withdrawals.js';
import adminRoutes from './routes/admin.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const publicDir = path.resolve(__dirname, '../public');

const app = express();

app.use(cors());

// Raw body for webhook signature verification before JSON parser
app.use('/api/payments/webhook', express.raw({ type: 'application/json' }));

app.use(express.json({ limit: '2mb' }));
app.use(express.urlencoded({ extended: true }));

app.use(express.static(publicDir));

app.get('/api/health', async (_req, res) => {
  try {
    await query('SELECT 1');
    return res.json({ status: 'ok', service: 'ZELOS', timestamp: new Date().toISOString() });
  } catch (err) {
    return res.status(503).json({ status: 'degraded', error: err.message });
  }
});

app.use('/api/auth', authRoutes);
app.use('/api/profiles', profileRoutes);
app.use('/api/games', gameRoutes);
app.use('/api/events', eventRoutes);
app.use('/api/matches', matchRoutes);
app.use('/api', pointsAndPaymentsRoutes);
app.use('/api/withdrawals', withdrawalRoutes);
app.use('/api/admin', adminRoutes);

app.get('*', (_req, res) => {
  return res.sendFile(path.join(publicDir, 'index.html'));
});

app.use((err, _req, res, _next) => {
  return res.status(500).json({ error: 'Internal server error.', detail: err.message });
});

if (env.nodeEnv !== 'test') {
  app.listen(env.port, () => {
    console.log(`ZELOS server running on ${env.appUrl} (port ${env.port})`);
  });
}

export default app;
