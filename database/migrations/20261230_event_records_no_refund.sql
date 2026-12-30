BEGIN;
CREATE TABLE IF NOT EXISTS event_records (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id UUID NOT NULL REFERENCES events(id) ON DELETE RESTRICT,
  record_type VARCHAR(32) NOT NULL,
  snapshot JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_event_records_event_created ON event_records(event_id, created_at);
ALTER TABLE event_records ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON event_records FROM anon, authenticated;
COMMIT;
