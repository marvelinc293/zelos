ALTER TABLE public.users
  ADD COLUMN IF NOT EXISTS custom_theme_unlocked_at timestamptz;

COMMENT ON COLUMN public.users.custom_theme_unlocked_at IS
  'Timestamp when the user permanently unlocked custom theme colour selection with the one-time 10 ZP payment.';
