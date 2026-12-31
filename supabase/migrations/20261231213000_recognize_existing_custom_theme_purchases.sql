UPDATE public.users u
SET custom_theme_unlocked_at = COALESCE(u.custom_theme_unlocked_at, (
  SELECT MIN(pt.created_at)
  FROM public.points_transactions pt
  WHERE pt.user_id = u.id
    AND pt.delta = -10
    AND pt.reason IN ('Custom theme and accent colours', 'Permanent custom theme unlock')
))
WHERE EXISTS (
  SELECT 1 FROM public.points_transactions pt
  WHERE pt.user_id = u.id
    AND pt.delta = -10
    AND pt.reason IN ('Custom theme and accent colours', 'Permanent custom theme unlock')
);
