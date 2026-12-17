CREATE TABLE hub_freight_policy (
  id text PRIMARY KEY CHECK (id = 'network'),
  version integer NOT NULL CHECK (version > 0),
  rule jsonb NOT NULL CHECK (jsonb_typeof(rule) = 'object'),
  "updatedAt" timestamptz(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

ALTER TABLE hub_freight_policy ENABLE ROW LEVEL SECURITY;
