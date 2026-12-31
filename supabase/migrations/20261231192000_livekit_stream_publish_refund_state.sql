ALTER TABLE private.live_match_streams ADD COLUMN IF NOT EXISTS published_at TIMESTAMPTZ;
ALTER TABLE private.live_match_streams ADD COLUMN IF NOT EXISTS refunded_at TIMESTAMPTZ;
