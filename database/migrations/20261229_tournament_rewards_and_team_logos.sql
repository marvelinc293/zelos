-- ZELOS tournament rewards and team registration details
ALTER TABLE public.events
  ADD COLUMN IF NOT EXISTS prize_mode VARCHAR(24) NOT NULL DEFAULT 'zelos_points',
  ADD COLUMN IF NOT EXISTS prize_details JSONB NOT NULL DEFAULT '{"first":3,"second":2,"third":1,"unit":"ZP"}'::jsonb,
  ADD COLUMN IF NOT EXISTS prize_total NUMERIC(12,2) NOT NULL DEFAULT 0;
ALTER TABLE public.events
  DROP CONSTRAINT IF EXISTS events_prize_mode_check;
ALTER TABLE public.events
  ADD CONSTRAINT events_prize_mode_check CHECK (prize_mode IN ('zelos_points','custom'));
ALTER TABLE public.events
  DROP CONSTRAINT IF EXISTS events_prize_total_check;
ALTER TABLE public.events
  ADD CONSTRAINT events_prize_total_check CHECK (prize_total >= 0);

ALTER TABLE public.event_registrations
  ADD COLUMN IF NOT EXISTS team_name VARCHAR(64),
  ADD COLUMN IF NOT EXISTS team_logo_url TEXT;

ALTER TABLE public.events ADD COLUMN IF NOT EXISTS search_count INTEGER NOT NULL DEFAULT 0 CHECK (search_count >= 0);
