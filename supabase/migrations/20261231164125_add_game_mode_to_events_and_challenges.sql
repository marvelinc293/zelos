ALTER TABLE public.events
  ADD COLUMN IF NOT EXISTS game_type text NOT NULL DEFAULT '';

ALTER TABLE public.user_challenges
  ADD COLUMN IF NOT EXISTS game_type text NOT NULL DEFAULT '';

ALTER TABLE public.events
  ADD CONSTRAINT events_game_type_length_check
  CHECK (char_length(game_type) <= 120);

ALTER TABLE public.user_challenges
  ADD CONSTRAINT user_challenges_game_type_length_check
  CHECK (char_length(game_type) <= 120);
