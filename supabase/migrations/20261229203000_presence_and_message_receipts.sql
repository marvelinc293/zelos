ALTER TABLE public.direct_messages
  ADD COLUMN IF NOT EXISTS delivered_at timestamptz;

CREATE TABLE IF NOT EXISTS public.user_presence (
  user_id uuid PRIMARY KEY REFERENCES public.users(id) ON DELETE CASCADE,
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  typing_to_user_id uuid REFERENCES public.users(id) ON DELETE CASCADE,
  typing_updated_at timestamptz
);
CREATE INDEX IF NOT EXISTS user_presence_last_seen_idx
  ON public.user_presence(last_seen_at DESC);

ALTER TABLE public.user_presence ENABLE ROW LEVEL SECURITY;
