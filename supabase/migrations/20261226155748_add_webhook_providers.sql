-- Donation platforms and their webhook secrets, managed from the admin dashboard instead of .env.
-- Secrets are encrypted at rest by Supabase Vault; this table only references them.

create table public.webhook_providers (
  name varchar(32) primary key check (name ~ '^[a-z0-9_-]+$'),
  enabled boolean not null default false,
  secret_id uuid unique references vault.secrets (id) on delete set null,
  updated_at timestamptz not null default now()
);

-- Server-only, like the other tables.
alter table public.webhook_providers enable row level security;
revoke all on table public.webhook_providers from anon, authenticated;
