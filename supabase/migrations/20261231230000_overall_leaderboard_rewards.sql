CREATE TABLE IF NOT EXISTS private.leaderboard_daily_reward_runs (
  award_date date PRIMARY KEY,
  processed_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS private.leaderboard_first_top_three_awards (
  user_id uuid PRIMARY KEY REFERENCES public.users(id) ON DELETE CASCADE,
  awarded_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE private.leaderboard_daily_reward_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.leaderboard_first_top_three_awards ENABLE ROW LEVEL SECURITY;
