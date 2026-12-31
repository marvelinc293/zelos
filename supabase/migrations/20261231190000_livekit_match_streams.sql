CREATE TABLE IF NOT EXISTS live_match_streams (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  challenge_id UUID NOT NULL REFERENCES user_challenges(id) ON DELETE CASCADE,
  host_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  room_name TEXT NOT NULL UNIQUE,
  duration_minutes INTEGER NOT NULL CHECK (duration_minutes BETWEEN 5 AND 120 AND duration_minutes % 5 = 0),
  zp_cost INTEGER NOT NULL CHECK (zp_cost = duration_minutes / 5),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','ended','expired')),
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL,
  ended_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS live_match_streams_active_idx ON live_match_streams(expires_at) WHERE status='active';
CREATE INDEX IF NOT EXISTS live_match_streams_challenge_idx ON live_match_streams(challenge_id,created_at DESC);
COMMENT ON TABLE live_match_streams IS 'Optional public LiveKit broadcasts for accepted private 1v1 challenges. ZP debit is recorded in points_transactions.';
