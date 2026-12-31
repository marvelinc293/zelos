CREATE SCHEMA IF NOT EXISTS private;
ALTER TABLE public.live_match_streams SET SCHEMA private;
COMMENT ON SCHEMA private IS 'Internal ZELOS application data not exposed through the public Supabase API.';
