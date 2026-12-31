-- Persist one equipped profile frame and one equipped profile pet per user.
-- Ownership remains recorded in user_cosmetics; this table only stores selection.
CREATE TABLE IF NOT EXISTS public.user_equipped_cosmetics (
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  cosmetic_kind varchar(16) NOT NULL CHECK (cosmetic_kind IN ('frame','pet')),
  cosmetic_key varchar(64) NOT NULL,
  equipped_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, cosmetic_kind),
  CONSTRAINT user_equipped_cosmetics_owned_fk
    FOREIGN KEY (user_id, cosmetic_key)
    REFERENCES public.user_cosmetics(user_id, cosmetic_key)
    ON DELETE CASCADE
);

ALTER TABLE public.user_equipped_cosmetics ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.user_equipped_cosmetics FROM anon, authenticated;
