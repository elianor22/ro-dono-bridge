-- `donations.provider` already records where each donation came from. These indexes let the dashboard
-- load the newest events of one platform, or of all of them, without reading the whole table.

create index idx_donations_provider_updated on public.donations (provider, updated_at desc);
create index idx_donations_updated on public.donations (updated_at desc);
