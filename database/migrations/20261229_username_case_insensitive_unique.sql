CREATE UNIQUE INDEX IF NOT EXISTS users_username_lower_key ON public.users (lower(username));
