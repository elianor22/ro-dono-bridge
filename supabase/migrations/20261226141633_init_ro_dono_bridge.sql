-- Initial schema for ro-dono-bridge.
-- Mirrors src/db/migrations/202612230001_init_ro_dono_bridge.ts, which remains the MySQL /
-- self-hosted Postgres path. On Supabase, run the app with DB_AUTO_MIGRATE=false.

create table public.donations (
  id varchar(160) primary key,
  provider varchar(32) not null,
  transaction_id varchar(128) not null,
  donor_name varchar(50) not null,
  amount bigint not null,
  currency varchar(10) not null,
  message varchar(200) not null,
  status varchar(24) not null,
  leased_until bigint not null default 0,
  created_at varchar(40) not null,
  received_at varchar(40) not null,
  updated_at varchar(40) not null,
  constraint uq_donations_provider_tx unique (provider, transaction_id)
);

create index idx_donations_poll on public.donations (status, leased_until, received_at);

create table public.idempotency_keys (
  id varchar(160) primary key,
  provider varchar(32) not null,
  expires_at bigint not null,
  created_at bigint not null
);

create index idx_idempotency_expires on public.idempotency_keys (expires_at);

create table public.security_logs (
  id varchar(80) primary key,
  kind varchar(16) not null,
  provider varchar(32) not null,
  status varchar(32) not null,
  detail varchar(200) not null,
  created_at varchar(40) not null,
  created_at_ms bigint not null
);

create index idx_security_logs_time on public.security_logs (created_at_ms);

-- Only the Express server uses these tables, connecting as their owner (which bypasses RLS).
-- RLS without policies plus revoked grants keeps them closed to the public Data API keys.
alter table public.donations enable row level security;
alter table public.idempotency_keys enable row level security;
alter table public.security_logs enable row level security;

revoke all on table public.donations, public.idempotency_keys, public.security_logs
  from anon, authenticated;
