-- database/schema.sql — PostgreSQL Schema for ZELOS Tournament Platform

CREATE TABLE IF NOT EXISTS games (
  id SERIAL PRIMARY KEY,
  slug VARCHAR(80) UNIQUE NOT NULL,
  name VARCHAR(120) NOT NULL,
  category VARCHAR(80) NOT NULL,
  required_player_id_label VARCHAR(120) NOT NULL,
  default_match_format VARCHAR(100) NOT NULL,
  verification_instructions TEXT NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS tournaments (
  id SERIAL PRIMARY KEY,
  title VARCHAR(160) NOT NULL,
  game_id INTEGER NOT NULL REFERENCES games(id) ON DELETE RESTRICT,
  host_handle VARCHAR(100) NOT NULL,
  max_participants INTEGER NOT NULL CHECK (max_participants BETWEEN 2 AND 256),
  entry_fee NUMERIC(10, 2) NOT NULL DEFAULT 0.00 CHECK (entry_fee >= 0),
  max_free_slots INTEGER NOT NULL DEFAULT 0 CHECK (max_free_slots >= 0),
  claimed_free_slots INTEGER NOT NULL DEFAULT 0 CHECK (claimed_free_slots >= 0),
  access_code VARCHAR(12),
  status VARCHAR(32) NOT NULL DEFAULT 'OPEN',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS entries (
  id SERIAL PRIMARY KEY,
  tournament_id INTEGER NOT NULL REFERENCES tournaments(id) ON DELETE CASCADE,
  player_handle VARCHAR(100) NOT NULL,
  game_player_id VARCHAR(140) NOT NULL,
  used_free_slot BOOLEAN NOT NULL DEFAULT FALSE,
  zelos_points INTEGER NOT NULL DEFAULT 0,
  win_streak INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (tournament_id, player_handle)
);

CREATE TABLE IF NOT EXISTS matches (
  id SERIAL PRIMARY KEY,
  tournament_id INTEGER NOT NULL REFERENCES tournaments(id) ON DELETE CASCADE,
  round_number INTEGER NOT NULL CHECK (round_number >= 1),
  player_a_handle VARCHAR(100) NOT NULL,
  player_b_handle VARCHAR(100),
  reported_winner_handle VARCHAR(100),
  score_summary VARCHAR(200),
  screenshot_url TEXT,
  ai_model VARCHAR(64) DEFAULT 'gemini-helium',
  ai_decision VARCHAR(32),
  ai_confidence NUMERIC(4, 3),
  ai_notes TEXT,
  final_decision VARCHAR(32) NOT NULL DEFAULT 'PENDING',
  final_winner_handle VARCHAR(100),
  override_by VARCHAR(100),
  override_reason TEXT,
  overridden_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
