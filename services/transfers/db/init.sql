CREATE TABLE IF NOT EXISTS transfers (
  id uuid PRIMARY KEY,
  from_account_id uuid NOT NULL,
  to_account_id uuid NOT NULL,
  amount_minor bigint NOT NULL CHECK (amount_minor > 0),
  status text NOT NULL CHECK (status IN ('pending','completed','rejected')),
  reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
