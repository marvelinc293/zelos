-- Public tournament spectators receive the same start announcement as registered players.
CREATE TABLE IF NOT EXISTS event_spectators (
  event_id UUID NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  followed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (event_id,user_id)
);

CREATE INDEX IF NOT EXISTS idx_event_spectators_user ON event_spectators(user_id,event_id);
