-- ZELOS Competitive Gaming Platform Schema (PostgreSQL)

BEGIN;

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- Enums
DO $$ BEGIN
  CREATE TYPE user_role AS ENUM ('user', 'admin');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE token_purpose AS ENUM ('verify_email', 'reset_password');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE game_status AS ENUM ('active', 'disabled', 'pending_approval');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE match_format AS ENUM ('1v1', 'Team/Squad', 'Battle Royale Placement', 'High Score/Time');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE event_type AS ENUM ('league', 'tournament');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE event_visibility AS ENUM ('public', 'private');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE event_status AS ENUM ('draft', 'open', 'live', 'completed', 'cancelled');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE registration_status AS ENUM ('registered', 'eliminated', 'withdrawn');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE match_status AS ENUM ('scheduled', 'awaiting_verification', 'disputed', 'completed', 'draw');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE ai_verdict_status AS ENUM ('approved', 'needs_review', 'rejected', 'disputed');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE penalty_level AS ENUM ('warning', 'temp_ban_3h', 'suspension');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE ledger_account_type AS ENUM ('user_wallet', 'platform_revenue', 'prize_escrow', 'bonus_pool');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE tx_status AS ENUM ('pending', 'confirmed', 'refunded', 'failed');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE withdrawal_status AS ENUM ('pending', 'approved', 'flagged', 'paid', 'rejected');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- Users & Roles
CREATE TABLE IF NOT EXISTS users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  username VARCHAR(32) NOT NULL UNIQUE,
  display_name VARCHAR(64) NOT NULL,
  email VARCHAR(255) NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role user_role NOT NULL DEFAULT 'user',
  avatar_url TEXT,
  gender VARCHAR(32),
  country VARCHAR(100),
  phone_number VARCHAR(32),
  whatsapp_number VARCHAR(32),
  google_sub VARCHAR(255) UNIQUE,
  username_color VARCHAR(16) NOT NULL DEFAULT '#F3F5F9',
  onboarding_completed BOOLEAN NOT NULL DEFAULT FALSE,
  profile_bio TEXT,
  unique_player_id VARCHAR(24) NOT NULL UNIQUE,
  email_verified BOOLEAN NOT NULL DEFAULT FALSE,
  free_host_slots_used INTEGER NOT NULL DEFAULT 0 CHECK (free_host_slots_used >= 0 AND free_host_slots_used <= 4),
  penalty_level INTEGER NOT NULL DEFAULT 0 CHECK (penalty_level >= 0),
  suspended_until TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS user_cosmetics (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  cosmetic_key VARCHAR(64) NOT NULL,
  purchased_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (user_id, cosmetic_key)
);

ALTER TABLE user_cosmetics ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS auth_tokens (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  purpose token_purpose NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ,
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0 AND attempts <= 5),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS direct_messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  sender_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  recipient_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  body TEXT NOT NULL CHECK (char_length(body) BETWEEN 1 AND 4000),
  read_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (sender_id <> recipient_id)
);

-- Supported Games Catalog
CREATE TABLE IF NOT EXISTS games (
  id SERIAL PRIMARY KEY,
  slug VARCHAR(80) NOT NULL UNIQUE,
  name VARCHAR(120) NOT NULL UNIQUE,
  category VARCHAR(80) NOT NULL,
  icon_asset VARCHAR(255) NOT NULL,
  required_player_id_label VARCHAR(120) NOT NULL,
  default_match_format match_format NOT NULL,
  verification_instructions TEXT NOT NULL,
  status game_status NOT NULL DEFAULT 'active',
  submitted_by_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS user_favorite_games (
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  game_id INTEGER NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, game_id)
);

-- Linked Game IDs & Player Rankings
CREATE TABLE IF NOT EXISTS player_game_ids (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  game_id INTEGER NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  in_game_id VARCHAR(120) NOT NULL,
  verified BOOLEAN NOT NULL DEFAULT FALSE,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (user_id, game_id)
);

CREATE TABLE IF NOT EXISTS player_stats (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  game_id INTEGER REFERENCES games(id) ON DELETE CASCADE,
  wins INTEGER NOT NULL DEFAULT 0 CHECK (wins >= 0),
  losses INTEGER NOT NULL DEFAULT 0 CHECK (losses >= 0),
  draws INTEGER NOT NULL DEFAULT 0 CHECK (draws >= 0),
  points INTEGER NOT NULL DEFAULT 0,
  elo_rating INTEGER NOT NULL DEFAULT 1200,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_player_stats_user_game
  ON player_stats (user_id, COALESCE(game_id, 0));

CREATE TABLE IF NOT EXISTS notifications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type VARCHAR(64) NOT NULL,
  title VARCHAR(160) NOT NULL,
  message TEXT NOT NULL,
  read_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Tournaments & Leagues
CREATE TABLE IF NOT EXISTS events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  host_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  game_id INTEGER NOT NULL REFERENCES games(id) ON DELETE RESTRICT,
  title VARCHAR(140) NOT NULL,
  event_type event_type NOT NULL,
  visibility event_visibility NOT NULL DEFAULT 'public',
  access_code VARCHAR(32) NOT NULL UNIQUE,
  access_code_expires_at TIMESTAMPTZ NOT NULL,
  image_url TEXT NOT NULL,
  image_hash VARCHAR(128) NOT NULL,
  max_players INTEGER NOT NULL CHECK (max_players >= 2 AND max_players <= 256),
  entry_fee NUMERIC(12, 2) NOT NULL DEFAULT 0 CHECK (entry_fee >= 0),
  guaranteed_prize_pool NUMERIC(12, 2) NOT NULL DEFAULT 0 CHECK (guaranteed_prize_pool >= 0),
  prize_mode VARCHAR(24) NOT NULL DEFAULT 'zelos_points' CHECK (prize_mode IN ('zelos_points','custom')),
  prize_details JSONB NOT NULL DEFAULT '{"first":3,"second":2,"third":1,"unit":"ZP"}'::jsonb,
  prize_total NUMERIC(12, 2) NOT NULL DEFAULT 0 CHECK (prize_total >= 0),
  reward_type VARCHAR(24) NOT NULL DEFAULT 'non_monetary',
  entry_zp_fee INTEGER NOT NULL DEFAULT 0 CHECK (entry_zp_fee >= 0),
  competition_format JSONB NOT NULL DEFAULT '{}'::jsonb,
  hosting_cost_zp INTEGER NOT NULL DEFAULT 0 CHECK (hosting_cost_zp >= 0),
  promoted_until TIMESTAMPTZ,
  search_count INTEGER NOT NULL DEFAULT 0 CHECK (search_count >= 0),
  escrow_funded BOOLEAN NOT NULL DEFAULT FALSE,
  registration_deadline TIMESTAMPTZ NOT NULL,
  starts_at TIMESTAMPTZ NOT NULL,
  ends_at TIMESTAMPTZ NOT NULL,
  status event_status NOT NULL DEFAULT 'open',
  replay_saving_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  replay_price NUMERIC(12, 2) NOT NULL DEFAULT 1000 CHECK (replay_price >= 0),
  is_featured BOOLEAN NOT NULL DEFAULT FALSE,
  tier_rank INTEGER NOT NULL DEFAULT 1 CHECK (tier_rank >= 1),
  rules_text TEXT NOT NULL DEFAULT '',
  round_submission_deadlines JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_tournament_bracket_size CHECK (
    event_type = 'league' OR max_players IN (4, 8, 16, 32, 64, 128, 256)
  ),
  CONSTRAINT chk_event_dates CHECK (
    registration_deadline <= starts_at AND starts_at < ends_at
  )
);

CREATE TABLE IF NOT EXISTS event_registrations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id UUID NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status registration_status NOT NULL DEFAULT 'registered',
  final_position INTEGER CHECK (final_position IS NULL OR final_position >= 1),
  placement_points_awarded INTEGER NOT NULL DEFAULT 0,
  team_name VARCHAR(64),
  team_logo_url TEXT,
  registered_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (event_id, user_id)
);

CREATE TABLE IF NOT EXISTS event_spectators (
  event_id UUID NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  followed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (event_id,user_id)
);



CREATE INDEX IF NOT EXISTS idx_event_spectators_user ON event_spectators(user_id,event_id);

-- Fixtures, Matches, Submissions & Audit Trail
CREATE TABLE IF NOT EXISTS matches (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id UUID NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  round_number INTEGER NOT NULL CHECK (round_number >= 1),
  match_order INTEGER NOT NULL CHECK (match_order >= 1),
  player_a_id UUID REFERENCES users(id) ON DELETE SET NULL,
  player_b_id UUID REFERENCES users(id) ON DELETE SET NULL,
  score_a INTEGER,
  score_b INTEGER,
  winner_id UUID REFERENCES users(id) ON DELETE SET NULL,
  status match_status NOT NULL DEFAULT 'scheduled',
  spectate_url TEXT,
  submission_deadline TIMESTAMPTZ,
  resolved_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS match_spectators (
  match_id UUID NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  event_id UUID NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  followed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (match_id,user_id)
);
CREATE INDEX IF NOT EXISTS idx_match_spectators_user ON match_spectators(user_id,match_id);
CREATE INDEX IF NOT EXISTS idx_match_spectators_event ON match_spectators(event_id,match_id);


CREATE TABLE IF NOT EXISTS event_streams (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id UUID NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  match_id UUID REFERENCES matches(id) ON DELETE CASCADE,
  owner_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider VARCHAR(24) NOT NULL CHECK (provider IN ('youtube','twitch','kick','custom')),
  stream_url TEXT NOT NULL CHECK (stream_url ~* '^https://'),
  title VARCHAR(160) NOT NULL DEFAULT 'Live match',
  is_live BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS match_submissions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  match_id UUID NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  submitted_by UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  claimed_score_a INTEGER NOT NULL CHECK (claimed_score_a >= 0),
  claimed_score_b INTEGER NOT NULL CHECK (claimed_score_b >= 0),
  screenshot_url TEXT NOT NULL,
  screenshot_hash VARCHAR(128) NOT NULL,
  ai_status ai_verdict_status NOT NULL DEFAULT 'needs_review',
  ai_confidence NUMERIC(4, 3) NOT NULL DEFAULT 0 CHECK (ai_confidence >= 0 AND ai_confidence <= 1),
  ai_raw_json JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS match_audit_log (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  match_id UUID NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  actor_id UUID REFERENCES users(id) ON DELETE SET NULL,
  action VARCHAR(80) NOT NULL,
  previous_state JSONB,
  new_state JSONB,
  reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS penalties (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  match_id UUID REFERENCES matches(id) ON DELETE SET NULL,
  level penalty_level NOT NULL,
  reason TEXT NOT NULL,
  expires_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Platform Configuration & Ledgers
CREATE TABLE IF NOT EXISTS platform_config (
  key VARCHAR(80) PRIMARY KEY,
  value_json JSONB NOT NULL,
  updated_by UUID REFERENCES users(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS ledger_accounts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id UUID REFERENCES users(id) ON DELETE RESTRICT,
  event_id UUID REFERENCES events(id) ON DELETE RESTRICT,
  account_type ledger_account_type NOT NULL,
  currency VARCHAR(16) NOT NULL DEFAULT 'BASE',
  balance NUMERIC(14, 2) NOT NULL DEFAULT 0 CHECK (balance >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS ledger_transactions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  debit_account_id UUID REFERENCES ledger_accounts(id) ON DELETE RESTRICT,
  credit_account_id UUID REFERENCES ledger_accounts(id) ON DELETE RESTRICT,
  amount NUMERIC(14, 2) NOT NULL CHECK (amount > 0),
  gateway_fee NUMERIC(14, 2) NOT NULL DEFAULT 0 CHECK (gateway_fee >= 0),
  reference_type VARCHAR(64) NOT NULL,
  reference_id UUID,
  gateway_tx_id VARCHAR(160),
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  status tx_status NOT NULL DEFAULT 'pending',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS points_transactions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  event_id UUID REFERENCES events(id) ON DELETE SET NULL,
  delta INTEGER NOT NULL,
  reason VARCHAR(160) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS withdrawals (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  amount NUMERIC(14, 2) NOT NULL CHECK (amount > 0),
  destination_meta JSONB NOT NULL,
  ai_precheck_status VARCHAR(32) NOT NULL DEFAULT 'pending',
  ai_precheck_notes TEXT,
  status withdrawal_status NOT NULL DEFAULT 'pending',
  reviewed_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_direct_messages_pair_created ON direct_messages (sender_id, recipient_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_direct_messages_recipient_unread ON direct_messages (recipient_id, read_at, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_event_streams_match_unique ON event_streams (match_id) WHERE match_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_event_streams_event_live ON event_streams (event_id, is_live);
CREATE INDEX IF NOT EXISTS idx_player_stats_game_points ON player_stats (game_id, points DESC, elo_rating DESC);
CREATE INDEX IF NOT EXISTS idx_player_stats_overall ON player_stats (points DESC, elo_rating DESC);

CREATE INDEX IF NOT EXISTS idx_events_visibility_status ON events (visibility, status);
CREATE INDEX IF NOT EXISTS idx_events_access_code ON events (access_code);
CREATE INDEX IF NOT EXISTS idx_matches_event_round ON matches (event_id, round_number);
CREATE INDEX IF NOT EXISTS idx_points_tx_user ON points_transactions (user_id, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_ledger_transactions_gateway_reference ON ledger_transactions (gateway_tx_id) WHERE gateway_tx_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_withdrawals_status ON withdrawals (status, created_at DESC);

COMMIT;
