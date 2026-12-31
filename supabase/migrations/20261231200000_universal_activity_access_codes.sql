CREATE TABLE IF NOT EXISTS public.activity_access_codes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code varchar(16) NOT NULL UNIQUE,
  activity_type text NOT NULL CHECK (activity_type IN ('event','match','stream')),
  activity_id text NOT NULL,
  owner_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  visibility text NOT NULL DEFAULT 'private' CHECK (visibility IN ('public','private')),
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS activity_access_codes_target_idx
  ON public.activity_access_codes(activity_type,activity_id);
CREATE INDEX IF NOT EXISTS activity_access_codes_expiry_idx
  ON public.activity_access_codes(expires_at);
ALTER TABLE public.activity_access_codes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.activity_access_codes FROM anon, authenticated;
