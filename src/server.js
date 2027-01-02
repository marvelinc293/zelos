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
// Serve the rebuilt ZELOS interface as the only general application entry point.
app.get('/', (_req, res) => res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate').set('Pragma', 'no-cache').set('Expires', '0').redirect(302, '/new-ui/'));
// Never let browsers or intermediary caches retain an old HTML shell across deploys.
app.use((req, res, next) => {
  if (req.path === '/' || req.path.endsWith('.html')) {
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.set('Pragma', 'no-cache');
    res.set('Expires', '0');
  }
  next();
});
app.get('/legacy', (_req, res) => res.redirect(302, '/new-ui/'));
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

app.get('*', (req, res) => {
  // Keep the existing authentication screens available until their native
  // replacements are completed; every other former-site URL returns to new UI.
  if (req.path === '/signin' || req.path === '/signin/') {
    return res.sendFile(path.join(publicDir, 'new-ui', 'signin.html'));
  }
  if (['/register', '/verify-email'].includes(req.path)) {
    return res.sendFile(path.join(publicDir, 'index.html'));
  }
  return res.redirect(302, '/new-ui/');
});

app.use((err, _req, res, _next) => {
  return res.status(500).json({ error: 'Internal server error.', detail: err.message });
});

// Each maintenance task is single-flight: a slow run is allowed to finish rather
// than starting another copy on the next interval and multiplying DB connections.
function scheduleSingleFlight(name, task, intervalMs) {
  let running = false;
  const run = async () => {
    if (running) {
      console.warn(`ZELOS ${name} skipped: previous run is still active.`);
      return;
    }
    running = true;
    try {
      await task();
    } catch (err) {
      console.error(`ZELOS ${name} error:`, err?.message || err);
    } finally {
      running = false;
    }
  };
  void run();
  return setInterval(run, intervalMs);
}

if (env.nodeEnv !== 'test') {
  app.listen(env.port, '0.0.0.0', () => {
    console.log(`ZELOS server running on port ${env.port}`);
    console.log(`ZELOS database pool configured: max=${env.databasePoolMax}`);

    scheduleSingleFlight('tournament scheduler', processScheduledTournamentStarts, 30 * 1000);

    scheduleSingleFlight('result deadline resolver', async () => {
      // Run these sequentially to avoid doubling the resolver's peak DB demand.
      const matches = await processMatchResultDeadlines();
      const challenges = await processChallengeResultDeadlines();
      if (matches.resolved || challenges.resolved) {
        console.log('ZELOS unopposed result deadlines resolved:', {
          matches: matches.resolved,
          challenges: challenges.resolved,
        });
      }
    }, 30 * 1000);

    scheduleSingleFlight('first-time leaderboard reward check', checkFirstTimeOverallTopThree, 60 * 1000);
    scheduleSingleFlight('daily leaderboard rewards', runDailyOverallLeaderboardRewards, 30 * 1000);
    scheduleSingleFlight('live-stream expiry', expireLiveMatchStreams, 15 * 1000);
  });
}

export default app;
