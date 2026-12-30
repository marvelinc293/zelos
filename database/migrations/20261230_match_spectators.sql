-- Match-level spectator subscriptions are separate from tournament-wide follows.
CREATE TABLE IF NOT EXISTS match_spectators (
  match_id UUID NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  event_id UUID NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  followed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (match_id,user_id)
);

CREATE INDEX IF NOT EXISTS idx_match_spectators_user ON match_spectators(user_id,match_id);
CREATE INDEX IF NOT EXISTS idx_match_spectators_event ON match_spectators(event_id,match_id);
