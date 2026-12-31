import express from 'express';
import cors from 'cors';
import path from 'path';
import { fileURLToPath } from 'url';
import { env } from './config/env.js';
import { query } from './config/db.js';
import authRoutes from './routes/auth.js';
import profileRoutes from './routes/profiles.js';
import gameRoutes from './routes/games.js';
import eventRoutes, { processScheduledTournamentStarts } from './routes/events.js';
import matchRoutes, { processMatchResultDeadlines } from './routes/matches.js';
import pointsAndPaymentsRoutes from './routes/pointsAndPayments.js';
import withdrawalRoutes from './routes/withdrawals.js';
import adminRoutes from './routes/admin.js';
import socialRoutes, { processChallengeResultDeadlines } from './routes/social.js';
import notificationRoutes from './routes/notifications.js';
import assistantRoutes from './routes/assistant.js';
import liveStreamRoutes, { expireLiveMatchStreams } from './routes/liveStreams.js';
import { runDailyOverallLeaderboardRewards, checkFirstTimeOverallTopThree } from './lib/leaderboardRewards.js';
import activityCodeRoutes from './routes/activityCodes.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const publicDir = path.resolve(__dirname, '../public');

const app = express();

app.use(cors());
app.use('/api/payments/webhook', express.raw({ type: 'application/json' }));
app.use(express.json({ limit: '2mb' }));
app.use(express.urlencoded({ extended: true }));
app.use(express.static(publicDir));

// Liveness: confirm the HTTP process is running without waiting on external services.
app.get('/api/health', (_req, res) => {
  return res.json({ status: 'ok', service: 'ZELOS', timestamp: new Date().toISOString() });
});

// Readiness: verify the database separately, with bounded connection/query timeouts.
app.get('/api/ready', async (_req, res) => {
  try {
    await query('SELECT 1');
    return res.json({ status: 'ready', service: 'ZELOS', database: 'connected' });
  } catch (err) {
    console.error('ZELOS database readiness check failed:', err.code || 'DATABASE_UNAVAILABLE');
    return res.status(503).json({
      status: 'not_ready',
      service: 'ZELOS',
      database: 'unavailable',
      code: err.code || 'DATABASE_UNAVAILABLE',
    });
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
app.use('/api/social', socialRoutes);
app.use('/api/notifications', notificationRoutes);
app.use('/api/assistant', assistantRoutes);
app.use('/api/live-streams', liveStreamRoutes);
app.use('/api/activity-codes', activityCodeRoutes);

app.get('*', (_req, res) => {
  return res.sendFile(path.join(publicDir, 'index.html'));
});

app.use((err, _req, res, _next) => {
  return res.status(500).json({ error: 'Internal server error.', detail: err.message });
});

if (env.nodeEnv !== 'test') {
  app.listen(env.port, '0.0.0.0', () => {
    console.log(`ZELOS server running on port ${env.port}`);
    const runTournamentScheduler = () => processScheduledTournamentStarts().catch(err =>
      console.error('ZELOS tournament scheduler error:', err?.message || err)
    );
    runTournamentScheduler();
    setInterval(runTournamentScheduler, 30 * 1000);
    const resolveResultDeadlines = async () => {
      try {
        const [matches, challenges] = await Promise.all([
          processMatchResultDeadlines(),
          processChallengeResultDeadlines(),
        ]);
        if (matches.resolved || challenges.resolved) {
          console.log('ZELOS unopposed result deadlines resolved:', {matches:matches.resolved,challenges:challenges.resolved});
        }
      } catch (err) {
        console.error('ZELOS result deadline resolver error:', err?.message || err);
      }
    };
    void resolveResultDeadlines();
    setInterval(resolveResultDeadlines, 30 * 1000);
    const checkLeaderboardEntries = () => checkFirstTimeOverallTopThree().catch(err =>
      console.error('ZELOS first-time leaderboard reward check error:', err?.message || err)
    );
    void checkLeaderboardEntries();
    setInterval(checkLeaderboardEntries, 60 * 1000);
    const runLeaderboardRewards = () => runDailyOverallLeaderboardRewards().catch(err =>
      console.error('ZELOS daily leaderboard reward error:', err?.message || err)
    );
    void runLeaderboardRewards();
    setInterval(runLeaderboardRewards, 30 * 1000);
    const expireStreams = () => expireLiveMatchStreams().catch(err => console.error('ZELOS stream expiry error:', err?.message || err));
    expireStreams();
    setInterval(expireStreams, 15 * 1000);
  });
}

export default app;
