-- Waitlist row level security (#949). The landing page only ever adds a row
-- (joinWaitlist inserts through the publishable key, without reading the row
-- back), so the client roles get INSERT and nothing else: they can't list,
-- change or delete sign-ups. Reading the list is done with the service role,
-- which bypasses RLS.

ALTER TABLE waitlist ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON waitlist FROM anon, authenticated;
GRANT INSERT ON waitlist TO anon, authenticated;

CREATE POLICY "Anyone can join the waitlist"
  ON waitlist FOR INSERT
  TO anon, authenticated
  WITH CHECK (true);
