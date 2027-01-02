-- Restrict client roles to the operations supported by the current RLS policies.
-- Edge Functions continue to use service_role for server-side writes.
revoke all privileges on table
  public.profiles,
  public.campers,
  public.devices,
  public.telemetry,
  public.layouts,
  public.user_preferences,
  public.entitlements
from anon;

revoke all privileges on table
  public.profiles,
  public.campers,
  public.devices,
  public.telemetry,
  public.layouts,
  public.user_preferences,
  public.entitlements
from authenticated;

-- Profiles: users can read/create/update only their own row (RLS).
grant select, insert, update on table public.profiles to authenticated;

-- Camper records: owner-scoped CRUD is enforced by campers_owner_all.
grant select, insert, update, delete on table public.campers to authenticated;

-- Devices: owner-scoped reads and plan-aware inserts/updates are enforced by RLS.
grant select, insert, update on table public.devices to authenticated;

-- Telemetry is client-readable only; ingestion is handled by Edge Functions.
grant select on table public.telemetry to authenticated;

-- Layouts: owner-scoped reads and plan-aware inserts/updates are enforced by RLS.
grant select, insert, update on table public.layouts to authenticated;

-- Preferences: owner-scoped CRUD is enforced by preferences_owner_all.
grant select, insert, update, delete on table public.user_preferences to authenticated;

-- Entitlements are readable by their owner only; writes stay server-side.
grant select on table public.entitlements to authenticated;

-- The telemetry identity sequence is not needed by client roles.
revoke all privileges on sequence public.telemetry_id_seq from anon, authenticated;

-- Prevent future public-schema objects from inheriting broad API privileges.
alter default privileges for role postgres in schema public
  revoke all on tables from anon, authenticated;
alter default privileges for role postgres in schema public
  revoke all on sequences from anon, authenticated;
alter default privileges for role postgres in schema public
  revoke execute on functions from anon, authenticated;
alter default privileges for role postgres
  revoke execute on functions from public;

-- Cover foreign keys used by owner-scoped lookups and deletes.
create index if not exists campers_owner_id_idx
  on public.campers (owner_id);
create index if not exists layouts_camper_id_idx
  on public.layouts (camper_id);
create index if not exists layouts_owner_id_idx
  on public.layouts (owner_id);
create index if not exists user_preferences_active_layout_id_idx
  on public.user_preferences (active_layout_id);

