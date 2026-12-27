-- Roblox settings managed from the dashboard instead of .env. Always one row.

create table public.app_settings (
  id boolean primary key default true check (id),
  -- SHA-256 of the key the game sends. The key itself is shown once and never stored.
  roblox_key_hash varchar(64) check (roblox_key_hash ~ '^[0-9a-f]{64}$'),
  universe_id varchar(20) check (universe_id ~ '^[0-9]+$'),
  -- Open Cloud key, encrypted by Supabase Vault.
  open_cloud_secret_id uuid unique references vault.secrets (id) on delete set null,
  test_username varchar(20) check (test_username ~ '^[A-Za-z0-9_]+$'),
  updated_at timestamptz not null default now()
);

insert into public.app_settings default values;

-- Server-only, like the other tables.
alter table public.app_settings enable row level security;
revoke all on table public.app_settings from anon, authenticated;
