-- PLANCIA CAMPER — schema logico PostgreSQL (bozza)
-- NON ESEGUIRE in produzione. Provider auth/database e policy RLS da definire.

CREATE TABLE app_users (
  id UUID PRIMARY KEY,
  auth_subject TEXT NOT NULL UNIQUE,
  email TEXT,
  display_name TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE plans (
  code TEXT PRIMARY KEY CHECK (code IN ('free', 'pro')),
  name TEXT NOT NULL
);
INSERT INTO plans(code, name) VALUES ('free','FREE'), ('pro','PRO');

CREATE TABLE subscriptions (
  id UUID PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES app_users(id),
  plan_code TEXT NOT NULL REFERENCES plans(code),
  billing_provider TEXT,
  provider_customer_id TEXT,
  provider_subscription_id TEXT UNIQUE,
  status TEXT NOT NULL CHECK (status IN ('trialing','active','past_due','canceled','incomplete','none')),
  current_period_start TIMESTAMPTZ,
  current_period_end TIMESTAMPTZ,
  cancel_at_period_end BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX subscriptions_user_idx ON subscriptions(user_id, updated_at DESC);

CREATE TABLE device_connections (
  id UUID PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES app_users(id),
  provider TEXT NOT NULL,
  label TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','connected','degraded','disconnected','error')),
  -- Riferimento a secret store esterno: mai token o password in chiaro nel DB.
  secret_ref TEXT,
  config JSONB NOT NULL DEFAULT '{}'::jsonb,
  last_seen_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE(user_id, provider, label)
);
CREATE INDEX device_connections_user_idx ON device_connections(user_id);

CREATE TABLE devices (
  id UUID PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES app_users(id),
  connection_id UUID NOT NULL REFERENCES device_connections(id),
  provider_device_id TEXT NOT NULL,
  device_type TEXT NOT NULL,
  label TEXT NOT NULL,
  capabilities JSONB NOT NULL DEFAULT '[]'::jsonb,
  enabled BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE(connection_id, provider_device_id)
);
CREATE INDEX devices_user_idx ON devices(user_id);

CREATE TABLE layout_preferences (
  user_id UUID PRIMARY KEY REFERENCES app_users(id),
  layout_code TEXT NOT NULL DEFAULT 'adria-1989',
  settings JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE telemetry_latest (
  user_id UUID NOT NULL REFERENCES app_users(id),
  device_id UUID NOT NULL REFERENCES devices(id),
  metric TEXT NOT NULL,
  value NUMERIC,
  unit TEXT,
  observed_at TIMESTAMPTZ NOT NULL,
  quality TEXT NOT NULL DEFAULT 'ok',
  PRIMARY KEY(device_id, metric)
);
CREATE INDEX telemetry_latest_user_idx ON telemetry_latest(user_id, observed_at DESC);

CREATE TABLE command_audit (
  id UUID PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES app_users(id),
  device_id UUID NOT NULL REFERENCES devices(id),
  action TEXT NOT NULL,
  requested_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  completed_at TIMESTAMPTZ,
  result TEXT NOT NULL CHECK (result IN ('requested','accepted','succeeded','failed','denied')),
  request_id TEXT UNIQUE,
  detail JSONB NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX command_audit_user_idx ON command_audit(user_id, requested_at DESC);

-- Requisiti prima del deploy:
-- 1) policy RLS su TUTTE le tabelle con identità derivata da sessione verificata.
-- 2) ruoli DB separati: migration owner, backend runtime, read-only analytics.
-- 3) il browser non riceve credenziali DB o secret_ref.
-- 4) i controlli di piano si applicano lato API, oltre che nell'interfaccia.
-- 5) definire retention, partizionamento e storage storico prima di acquisire telemetria continua.
