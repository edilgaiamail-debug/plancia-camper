-- PLANCIA CAMPER — Supabase schema (prima migrazione isolata)
-- Da applicare SOLO a un nuovo progetto Supabase dedicato a Plancia Camper.
-- Non eseguire sul database di altri progetti. Nessuna tabella/API della Plancia Adria viene modificata.

create extension if not exists pgcrypto;

create table public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  display_name text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.plans (
  code text primary key check (code in ('free','pro')),
  name text not null,
  created_at timestamptz not null default now()
);
insert into public.plans(code,name) values ('free','FREE'),('pro','PRO')
on conflict (code) do update set name = excluded.name;

create table public.subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  plan_code text not null default 'free' references public.plans(code),
  provider text check (provider is null or provider = 'stripe'),
  stripe_customer_id text,
  stripe_subscription_id text unique,
  status text not null default 'none'
    check (status in ('none','incomplete','trialing','active','past_due','canceled','unpaid')),
  current_period_start timestamptz,
  current_period_end timestamptz,
  cancel_at_period_end boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index subscriptions_user_idx on public.subscriptions(user_id, updated_at desc);
create index subscriptions_customer_idx on public.subscriptions(stripe_customer_id);

create table public.device_connections (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  provider text not null,
  label text not null,
  status text not null default 'pending'
    check (status in ('pending','connected','degraded','disconnected','error')),
  -- Solo riferimento a secret manager/server-side vault; mai segreti in chiaro.
  secret_ref text,
  config jsonb not null default '{}'::jsonb,
  last_seen_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index device_connections_user_idx on public.device_connections(user_id);

create table public.devices (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  connection_id uuid not null references public.device_connections(id) on delete cascade,
  provider_device_id text not null,
  device_type text not null,
  label text not null,
  capabilities jsonb not null default '[]'::jsonb,
  enabled boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique(connection_id, provider_device_id)
);
create index devices_user_idx on public.devices(user_id);

create table public.layout_preferences (
  user_id uuid primary key references auth.users(id) on delete cascade,
  layout_code text not null default 'adria-1989',
  settings jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

create table public.telemetry_latest (
  user_id uuid not null references auth.users(id) on delete cascade,
  device_id uuid not null references public.devices(id) on delete cascade,
  metric text not null,
  value numeric,
  unit text,
  observed_at timestamptz not null,
  quality text not null default 'ok',
  primary key(device_id, metric)
);
create index telemetry_user_time_idx on public.telemetry_latest(user_id, observed_at desc);

create table public.command_audit (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  device_id uuid not null references public.devices(id) on delete cascade,
  action text not null,
  requested_at timestamptz not null default now(),
  completed_at timestamptz,
  result text not null default 'requested'
    check (result in ('requested','accepted','succeeded','failed','denied')),
  request_id text unique,
  detail jsonb not null default '{}'::jsonb
);
create index command_audit_user_time_idx on public.command_audit(user_id, requested_at desc);

-- Webhook Stripe: tabella scrivibile esclusivamente dal backend con service role.
create table public.stripe_webhook_events (
  event_id text primary key,
  event_type text not null,
  processed_at timestamptz not null default now()
);

-- RLS: isolamento per proprietario.
alter table public.profiles enable row level security;
alter table public.plans enable row level security;
alter table public.subscriptions enable row level security;
alter table public.device_connections enable row level security;
alter table public.devices enable row level security;
alter table public.layout_preferences enable row level security;
alter table public.telemetry_latest enable row level security;
alter table public.command_audit enable row level security;
alter table public.stripe_webhook_events enable row level security;

create policy "profiles_select_own" on public.profiles
  for select to authenticated using (id = auth.uid());
create policy "profiles_insert_own" on public.profiles
  for insert to authenticated with check (id = auth.uid());
create policy "profiles_update_own" on public.profiles
  for update to authenticated using (id = auth.uid()) with check (id = auth.uid());

create policy "plans_read_authenticated" on public.plans
  for select to authenticated using (true);

create policy "subscriptions_read_own" on public.subscriptions
  for select to authenticated using (user_id = auth.uid());
-- No client insert/update/delete for subscriptions: Stripe webhook/backend owns billing state.

create policy "connections_select_own" on public.device_connections
  for select to authenticated using (user_id = auth.uid());
create policy "connections_insert_own" on public.device_connections
  for insert to authenticated with check (user_id = auth.uid());
create policy "connections_update_own" on public.device_connections
  for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy "connections_delete_own" on public.device_connections
  for delete to authenticated using (user_id = auth.uid());

create policy "devices_select_own" on public.devices
  for select to authenticated using (user_id = auth.uid());
create policy "devices_insert_own" on public.devices
  for insert to authenticated with check (
    user_id = auth.uid() and exists (
      select 1 from public.device_connections c
      where c.id = connection_id and c.user_id = auth.uid()
    )
  );
create policy "devices_update_own" on public.devices
  for update to authenticated using (user_id = auth.uid()) with check (
    user_id = auth.uid() and exists (
      select 1 from public.device_connections c
      where c.id = connection_id and c.user_id = auth.uid()
    )
  );
create policy "devices_delete_own" on public.devices
  for delete to authenticated using (user_id = auth.uid());

create policy "layout_select_own" on public.layout_preferences
  for select to authenticated using (user_id = auth.uid());
create policy "layout_insert_own" on public.layout_preferences
  for insert to authenticated with check (user_id = auth.uid());
create policy "layout_update_own" on public.layout_preferences
  for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());

create policy "telemetry_select_own" on public.telemetry_latest
  for select to authenticated using (user_id = auth.uid());
-- Telemetry ingest is server-side only; no client insert/update/delete policies.

create policy "audit_select_own" on public.command_audit
  for select to authenticated using (user_id = auth.uid());
-- Audit writes are server-side only. No client command execution endpoint yet.

-- Stripe events are server-only. No authenticated/anon policies.
