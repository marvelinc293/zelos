BEGIN;

ALTER TABLE ledger_transactions
  ADD COLUMN IF NOT EXISTS metadata JSONB NOT NULL DEFAULT '{}'::jsonb;
CREATE UNIQUE INDEX IF NOT EXISTS idx_ledger_transactions_gateway_reference
  ON ledger_transactions (gateway_tx_id) WHERE gateway_tx_id IS NOT NULL;

ALTER TABLE events
  ADD COLUMN IF NOT EXISTS reward_type VARCHAR(24) NOT NULL DEFAULT 'non_monetary',
  ADD COLUMN IF NOT EXISTS entry_zp_fee INTEGER NOT NULL DEFAULT 0 CHECK (entry_zp_fee >= 0),
  ADD COLUMN IF NOT EXISTS competition_format JSONB NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS hosting_cost_zp INTEGER NOT NULL DEFAULT 0 CHECK (hosting_cost_zp >= 0),
  ADD COLUMN IF NOT EXISTS promoted_until TIMESTAMPTZ;

ALTER TABLE events DROP CONSTRAINT IF EXISTS chk_tournament_bracket_size;
ALTER TABLE events ADD CONSTRAINT chk_tournament_bracket_size
  CHECK (event_type = 'league' OR max_players IN (4, 8, 16, 32, 64, 128, 256));

INSERT INTO platform_config (key, value_json)
VALUES
  ('zp_pricing', '{"currency":"NGN","naira_per_zp":55,"purchase_step":20,"minimum_purchase":20,"maximum_purchase":5000}'::jsonb),
  ('hosting_prices', '{"monetary":{"4":2,"8":5,"16":10,"32":20,"64":40,"128":100,"256":200},"non_monetary":{"4":1,"8":3,"16":5,"32":10,"64":20,"128":40,"256":60}}'::jsonb),
  ('monetary_basic_prize_caps', '{"4":5000,"8":5000,"16":7000,"32":10000,"64":15000,"128":25000,"256":50000}'::jsonb),
  ('event_promotion', '{"enabled":true,"period_options_hours":[24,72,168]}'::jsonb)
ON CONFLICT (key) DO NOTHING;

COMMIT;
