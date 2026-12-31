ALTER TABLE public.user_challenges
  ADD COLUMN IF NOT EXISTS challenger_team_name text,
  ADD COLUMN IF NOT EXISTS challenger_team_logo_url text,
  ADD COLUMN IF NOT EXISTS challenged_team_name text,
  ADD COLUMN IF NOT EXISTS challenged_team_logo_url text,
  ADD COLUMN IF NOT EXISTS match_started_at timestamptz;

CREATE TABLE IF NOT EXISTS private.live_broadcasts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  host_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  title text NOT NULL DEFAULT 'ZELOS live screen',
  visibility text NOT NULL CHECK (visibility IN ('public','private')),
  access_code varchar(12) UNIQUE,
  room_name text NOT NULL UNIQUE,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','ended','expired')),
  zp_cost integer NOT NULL DEFAULT 1 CHECK (zp_cost = 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT (now() + interval '12 hours'),
  ended_at timestamptz,
  published_at timestamptz,
  CONSTRAINT private_broadcast_code_visibility CHECK (
    (visibility='private' AND access_code IS NOT NULL) OR
    (visibility='public' AND access_code IS NULL)
  )
);
CREATE INDEX IF NOT EXISTS live_broadcasts_active_idx
  ON private.live_broadcasts(status,visibility,created_at DESC)
  WHERE status='active';
CREATE INDEX IF NOT EXISTS live_broadcasts_host_idx
  ON private.live_broadcasts(host_id,created_at DESC);
