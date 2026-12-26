-- Dashboard users. Supabase Auth owns identity (auth.users); this table owns authorization.
-- The Express server reads `role` on every admin request, so changing it takes effect immediately.

create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  role text not null default 'user' check (role in ('user', 'admin')),
  created_at timestamptz not null default now()
);

-- Server-only, like the other tables: a signed-in user must never be able to edit their own role.
alter table public.profiles enable row level security;
revoke all on table public.profiles from anon, authenticated;

-- Kept outside `public` so the Data API cannot expose a security definer function.
create schema if not exists private;
revoke all on schema private from public, anon, authenticated;

create function private.handle_new_user()
returns trigger
language plpgsql
security definer set search_path = ''
as $$
begin
  -- Always the default role: sign-up metadata is user-controlled and must not grant access.
  insert into public.profiles (id) values (new.id);
  return new;
end;
$$;

revoke all on function private.handle_new_user() from public, anon, authenticated;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function private.handle_new_user();

insert into public.profiles (id)
select id from auth.users
on conflict (id) do nothing;
