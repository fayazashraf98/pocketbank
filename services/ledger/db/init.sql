CREATE TABLE IF NOT EXISTS ledger_entries (
  id bigserial PRIMARY KEY,
  transaction_id uuid NOT NULL,
  account_id uuid NOT NULL,
  amount_minor bigint NOT NULL CHECK (amount_minor <> 0),
  kind text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (transaction_id, account_id, kind)
);

CREATE INDEX IF NOT EXISTS idx_entries_account ON ledger_entries (account_id);

CREATE OR REPLACE FUNCTION forbid_change() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'ledger_entries is append-only';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS no_update_delete ON ledger_entries;
CREATE TRIGGER no_update_delete
  BEFORE UPDATE OR DELETE ON ledger_entries
  FOR EACH ROW EXECUTE FUNCTION forbid_change();

INSERT INTO ledger_entries (transaction_id, account_id, amount_minor, kind) VALUES
  ('5eed0000-0000-4000-8000-000000000001', '00000000-0000-0000-0000-000000000001', -10000, 'deposit'),
  ('5eed0000-0000-4000-8000-000000000001', 'b8fe7ef1-156b-42c8-875c-dc8d47fa7208', 10000, 'deposit'),
  ('5eed0000-0000-4000-8000-000000000002', '00000000-0000-0000-0000-000000000001', -5000, 'deposit'),
  ('5eed0000-0000-4000-8000-000000000002', '17bcb1f2-fd19-406a-a87a-c3b643031790', 5000, 'deposit'),
  ('5eed0000-0000-4000-8000-000000000003', '00000000-0000-0000-0000-000000000001', -2000, 'deposit'),
  ('5eed0000-0000-4000-8000-000000000003', 'c0c0c0c0-0000-4000-8000-000000000003', 2000, 'deposit')
ON CONFLICT DO NOTHING;
