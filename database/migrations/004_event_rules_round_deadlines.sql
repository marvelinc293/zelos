-- Tournament host rules and per-round match submission deadlines.
ALTER TABLE public.events
  ADD COLUMN IF NOT EXISTS rules_text TEXT NOT NULL DEFAULT '';

ALTER TABLE public.events
  ADD COLUMN IF NOT EXISTS round_submission_deadlines JSONB NOT NULL DEFAULT '[]'::jsonb;
