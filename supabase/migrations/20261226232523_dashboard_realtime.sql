-- Tells open dashboards that something changed, so they do not have to ask every few seconds.
-- The signal carries no data: the dashboard then loads the events through the Express API, and the
-- tables stay closed to the public Data API keys.

-- `profiles` is closed to signed-in users, so the policy below needs this to look up the role.
create function private.is_admin()
returns boolean
language sql
stable
security definer set search_path = ''
as $$
  select exists (
    select 1 from public.profiles where id = (select auth.uid()) and role = 'admin'
  );
$$;

revoke all on function private.is_admin() from public, anon;
grant execute on function private.is_admin() to authenticated;

-- Receiving only. Without an insert policy, no client can send on this channel.
create policy "Admins receive dashboard signals"
on realtime.messages
for select
to authenticated
using (
  (select realtime.topic()) = 'dashboard'
  and extension = 'broadcast'
  and (select private.is_admin())
);

create function private.signal_dashboard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  perform realtime.send('{}'::jsonb, 'changed', 'dashboard', true);
  return null;
exception when others then
  -- A donation must be stored even when Realtime has a problem.
  raise warning 'Could not signal the dashboard: %', sqlerrm;
  return null;
end;
$$;

revoke all on function private.signal_dashboard() from public, anon, authenticated;

create trigger signal_dashboard
  after insert or update or delete on public.donations
  for each statement execute function private.signal_dashboard();

create trigger signal_dashboard
  after insert on public.security_logs
  for each statement execute function private.signal_dashboard();
