-- Public account name on each platform, used to build the links on the /donate page.

alter table public.webhook_providers
  add column username varchar(50) check (username ~ '^[A-Za-z0-9_][A-Za-z0-9_.-]*$');
