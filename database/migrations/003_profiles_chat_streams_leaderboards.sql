ALTER TABLE public.users
  ADD COLUMN IF NOT EXISTS gender VARCHAR(32),
  ADD COLUMN IF NOT EXISTS onboarding_completed BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS profile_bio TEXT;

CREATE TABLE IF NOT EXISTS public.user_favorite_games (
  user_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  game_id INTEGER NOT NULL REFERENCES public.games(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, game_id)
);

CREATE TABLE IF NOT EXISTS public.direct_messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  sender_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  recipient_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  body TEXT NOT NULL CHECK (char_length(body) BETWEEN 1 AND 4000),
  read_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (sender_id <> recipient_id)
);
CREATE INDEX IF NOT EXISTS idx_direct_messages_pair_created ON public.direct_messages (sender_id, recipient_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_direct_messages_recipient_unread ON public.direct_messages (recipient_id, read_at, created_at DESC);

CREATE TABLE IF NOT EXISTS public.event_streams (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id UUID NOT NULL REFERENCES public.events(id) ON DELETE CASCADE,
  match_id UUID REFERENCES public.matches(id) ON DELETE CASCADE,
  owner_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  provider VARCHAR(24) NOT NULL CHECK (provider IN ('youtube','twitch','kick','custom')),
  stream_url TEXT NOT NULL CHECK (stream_url ~* '^https://'),
  title VARCHAR(160) NOT NULL DEFAULT 'Live match',
  is_live BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_event_streams_match_unique ON public.event_streams (match_id) WHERE match_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_event_streams_event_live ON public.event_streams (event_id, is_live);
CREATE INDEX IF NOT EXISTS idx_player_stats_game_points ON public.player_stats (game_id, points DESC, elo_rating DESC);
CREATE INDEX IF NOT EXISTS idx_player_stats_overall ON public.player_stats (points DESC, elo_rating DESC);
