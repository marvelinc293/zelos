import { query, withTransaction } from '../config/db.js';
import { createNotification, deliverPush } from './notifications.js';

const overallTopThreeSql = `
  SELECT u.id, u.username, u.display_name,
         SUM(ps.wins)::int AS wins, SUM(ps.losses)::int AS losses,
         SUM(ps.draws)::int AS draws,
         (SUM(ps.wins) * 3 + SUM(ps.draws))::int AS points,
         (SUM(ps.wins) + SUM(ps.losses) + SUM(ps.draws))::int AS matches,
         ROUND((SUM(ps.wins) * 3.0 + SUM(ps.draws)) /
           NULLIF(SUM(ps.wins) + SUM(ps.losses) + SUM(ps.draws),0), 2) AS average_points_per_game,
         GREATEST(100, 100 + SUM(ps.wins) * 10 + SUM(ps.draws) * 5)::int AS elo_rating
  FROM player_stats ps
  JOIN users u ON u.id = ps.user_id
  GROUP BY u.id, u.username, u.display_name
  HAVING SUM(ps.wins) + SUM(ps.losses) + SUM(ps.draws) > 0
  ORDER BY (SUM(ps.wins) * 3.0 + SUM(ps.draws)) / NULLIF(SUM(ps.wins) + SUM(ps.losses) + SUM(ps.draws),0) DESC, elo_rating DESC, wins DESC, lower(u.username) ASC
  LIMIT 3
`;

async function awardFirstTimeTopThree(client, players) {
  const jobs = [];
  for (let index = 0; index < players.length; index += 1) {
    const player = players[index];
    const inserted = await client.query(`
      INSERT INTO private.leaderboard_first_top_three_awards(user_id)
      VALUES($1) ON CONFLICT(user_id) DO NOTHING RETURNING user_id
    `, [player.id]);
    if (!inserted.rows[0]) continue;
    await client.query(
      'INSERT INTO points_transactions(user_id,delta,reason) VALUES($1,2,$2)',
      [player.id, 'First-time overall ZELOS top-three entry bonus']
    );
    const rank = index + 1;
    const notice = await createNotification(client, player.id, {
      type: 'leaderboard_first_top_three',
      title: 'You reached the ZELOS overall top three!',
      body: 'Congratulations! This is your first time entering the overall ZELOS top three. 2 ZP has been added to your balance. Daily overall rewards are 🪙 #1: 5 ZP, 🥈 #2: 3 ZP and 🥉 #3: 2 ZP at midnight Nigeria time.',
      data: { rank, zp_awarded: 2, reward_type: 'first_top_three_entry' },
      dedupeKey: 'leaderboard-first-top-three'
    });
    jobs.push({ userId: player.id, payload: {
      title: notice.title, body: notice.body, url: '/?leaderboard=overall',
      tag: 'leaderboard-first-top-three'
    }});
  }
  return jobs;
}

async function deliverJobs(jobs) {
  await Promise.all(jobs.map(job => deliverPush(job.userId, job.payload).catch(() => null)));
}

export async function awardFirstTimeOverallTopThree(players) {
  if (!Array.isArray(players) || !players.length) return;
  const jobs = await withTransaction(async client => {
    await client.query("SELECT pg_advisory_xact_lock(hashtext('zelos:leaderboard-first-top-three'))");
    return awardFirstTimeTopThree(client, players.slice(0, 3));
  });
  await deliverJobs(jobs);
}

export async function checkFirstTimeOverallTopThree() {
  const top = await query(overallTopThreeSql);
  await awardFirstTimeOverallTopThree(top.rows);
}

export async function runDailyOverallLeaderboardRewards() {
  const jobs = await withTransaction(async client => {
    await client.query("SELECT pg_advisory_xact_lock(hashtext('zelos:daily-overall-leaderboard-rewards'))");
    const clock = await client.query(`
      SELECT (NOW() AT TIME ZONE 'Africa/Lagos')::date AS award_date,
             (NOW() AT TIME ZONE 'Africa/Lagos')::time AS local_time
    `);
    const localTime = String(clock.rows[0]?.local_time || '');
    const hour = Number(localTime.slice(0, 2));
    const minute = Number(localTime.slice(3, 5));
    if (hour !== 0 || minute > 9) return [];

    const awardDate = clock.rows[0].award_date;
    const run = await client.query(`
      INSERT INTO private.leaderboard_daily_reward_runs(award_date)
      VALUES($1) ON CONFLICT(award_date) DO NOTHING RETURNING award_date
    `, [awardDate]);
    if (!run.rows[0]) return [];

    const top = await client.query(overallTopThreeSql);
    const players = top.rows;
    const pending = await awardFirstTimeTopThree(client, players);
    const rewards = [5, 3, 2];
    for (let index = 0; index < players.length; index += 1) {
      const player = players[index];
      const rank = index + 1;
      const amount = rewards[index];
      await client.query(
        'INSERT INTO points_transactions(user_id,delta,reason) VALUES($1,$2,$3)',
        [player.id, amount, 'Daily overall ZELOS leaderboard reward: position ' + rank + ' on ' + awardDate]
      );
      const medal = rank === 1 ? '🪙 #1' : rank === 2 ? '🥈 #2' : '🥉 #3';
      const notice = await createNotification(client, player.id, {
        type: 'leaderboard_daily_reward',
        title: 'Your daily ZELOS leaderboard reward',
        body: 'At the midnight Nigeria-time snapshot, you finished ' + medal + ' overall and received ' + amount + ' ZP. The overall top three can change throughout the day; the next reward snapshot is at midnight.',
        data: { rank, zp_awarded: amount, award_date: String(awardDate), reward_type: 'daily_overall_top_three' },
        dedupeKey: 'leaderboard-daily:' + String(awardDate)
      });
      pending.push({ userId: player.id, payload: {
        title: notice.title, body: notice.body, url: '/?leaderboard=overall',
        tag: 'leaderboard-daily-' + String(awardDate)
      }});
    }
    return pending;
  });
  await deliverJobs(jobs);
  return { notifications: jobs.length };
}
