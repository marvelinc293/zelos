ALTER TABLE public.user_equipped_cosmetics
  DROP CONSTRAINT IF EXISTS user_equipped_cosmetics_cosmetic_kind_check;
ALTER TABLE public.user_equipped_cosmetics
  ADD CONSTRAINT user_equipped_cosmetics_cosmetic_kind_check
  CHECK (cosmetic_kind IN ('frame','pet','shape'));
