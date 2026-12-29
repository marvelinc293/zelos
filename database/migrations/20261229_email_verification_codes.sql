ALTER TABLE public.auth_tokens ADD COLUMN IF NOT EXISTS attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE public.auth_tokens DROP CONSTRAINT IF EXISTS auth_tokens_attempts_check;
ALTER TABLE public.auth_tokens ADD CONSTRAINT auth_tokens_attempts_check CHECK (attempts >= 0 AND attempts <= 5);
