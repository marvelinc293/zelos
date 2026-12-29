-- ZELOS: standard user accounts with a separate admin role.
-- Applied to the production Supabase database on 2026-12-29.
BEGIN;
CREATE TYPE user_role_v2 AS ENUM ('user', 'admin');
ALTER TABLE public.users ALTER COLUMN role DROP DEFAULT;
ALTER TABLE public.users ALTER COLUMN role TYPE user_role_v2
  USING (CASE WHEN role::text = 'admin' THEN 'admin'::user_role_v2 ELSE 'user'::user_role_v2 END);
ALTER TABLE public.users ALTER COLUMN role SET DEFAULT 'user'::user_role_v2;
DROP TYPE user_role;
ALTER TYPE user_role_v2 RENAME TO user_role;
COMMIT;
