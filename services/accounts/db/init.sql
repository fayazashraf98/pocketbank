CREATE TABLE IF NOT EXISTS accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO accounts (id, owner_name) VALUES
  ('b8fe7ef1-156b-42c8-875c-dc8d47fa7208', 'Alice'),
  ('17bcb1f2-fd19-406a-a87a-c3b643031790', 'Bob'),
  ('c0c0c0c0-0000-4000-8000-000000000003', 'Carol')
ON CONFLICT DO NOTHING;
