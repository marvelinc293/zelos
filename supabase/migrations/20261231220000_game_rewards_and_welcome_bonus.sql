CREATE TABLE IF NOT EXISTS private.user_game_completion_records (
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  source_type text NOT NULL CHECK (source_type IN ('event_match','challenge')),
  source_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, source_type, source_id)
);

CREATE TABLE IF NOT EXISTS private.user_game_reward_progress (
  user_id uuid PRIMARY KEY REFERENCES public.users(id) ON DELETE CASCADE,
  completed_games integer NOT NULL DEFAULT 0 CHECK (completed_games >= 0),
  updated_at timestamptz NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS private.user_game_reward_milestones (
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  milestone_games integer NOT NULL CHECK (milestone_games > 0 AND milestone_games % 10 = 0),
  awarded_at timestamptz NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, milestone_games)
);

INSERT INTO private.user_game_completion_records(user_id,source_type,source_id)
SELECT participant.user_id,'event_match',m.id
FROM public.matches m
CROSS JOIN LATERAL (VALUES (m.player_a_id),(m.player_b_id)) AS participant(user_id)
WHERE m.status IN ('completed','draw') AND participant.user_id IS NOT NULL
ON CONFLICT DO NOTHING;

INSERT INTO private.user_game_completion_records(user_id,source_type,source_id)
SELECT participant.user_id,'challenge',c.id
FROM public.user_challenges c
CROSS JOIN LATERAL (VALUES (c.challenger_id),(c.challenged_id)) AS participant(user_id)
WHERE c.status='accepted' AND c.result_status='completed' AND participant.user_id IS NOT NULL
ON CONFLICT DO NOTHING;

INSERT INTO private.user_game_reward_progress(user_id,completed_games)
SELECT user_id,COUNT(*)::integer
FROM private.user_game_completion_records
GROUP BY user_id
ON CONFLICT(user_id) DO UPDATE
SET completed_games=EXCLUDED.completed_games,updated_at=NOW();

INSERT INTO public.points_transactions(user_id,delta,reason)
SELECT u.id,(10-COALESCE(SUM(pt.delta),0))::integer,'Welcome bonus top-up to 10 ZP'
FROM public.users u
LEFT JOIN public.points_transactions pt
  ON pt.user_id=u.id AND pt.reason ILIKE 'Welcome bonus:%'
GROUP BY u.id
HAVING COALESCE(SUM(pt.delta),0) < 10;
