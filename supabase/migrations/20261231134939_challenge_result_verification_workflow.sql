ALTER TABLE user_challenges
  ADD COLUMN IF NOT EXISTS result_status VARCHAR(24) NOT NULL DEFAULT 'not_submitted',
  ADD COLUMN IF NOT EXISTS result_score_challenger INTEGER,
  ADD COLUMN IF NOT EXISTS result_score_challenged INTEGER,
  ADD COLUMN IF NOT EXISTS result_winner_id UUID REFERENCES users(id),
  ADD COLUMN IF NOT EXISTS result_completed_at TIMESTAMPTZ;

CREATE TABLE IF NOT EXISTS challenge_result_submissions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  challenge_id UUID NOT NULL REFERENCES user_challenges(id) ON DELETE RESTRICT,
  submitted_by UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  own_score INTEGER NOT NULL CHECK (own_score >= 0 AND own_score <= 999),
  opponent_score INTEGER NOT NULL CHECK (opponent_score >= 0 AND opponent_score <= 999),
  score_challenger INTEGER NOT NULL CHECK (score_challenger >= 0 AND score_challenger <= 999),
  score_challenged INTEGER NOT NULL CHECK (score_challenged >= 0 AND score_challenged <= 999),
  screenshot_data_url TEXT NOT NULL,
  screenshot_hash VARCHAR(128) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(challenge_id, submitted_by)
);

CREATE INDEX IF NOT EXISTS challenge_result_submissions_challenge_idx
  ON challenge_result_submissions(challenge_id, created_at DESC);

CREATE TABLE IF NOT EXISTS challenge_result_audit (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  challenge_id UUID NOT NULL REFERENCES user_challenges(id) ON DELETE RESTRICT,
  actor_id UUID REFERENCES users(id) ON DELETE SET NULL,
  action VARCHAR(40) NOT NULL,
  previous_state JSONB,
  new_state JSONB,
  reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS challenge_result_audit_challenge_idx
  ON challenge_result_audit(challenge_id, created_at ASC);
