-- Етап 5–6: налаштування дороги (профілі зима/літо), ручний інтервал, токени віджета.
alter table public.user_settings
  add column profile text not null default 'winter' check (profile in ('winter', 'summer')),
  add column profiles jsonb not null default '{
    "winter": {"prep_min": 25, "buffer_min": 5, "bus_warn_min": 3, "walk_extra_min": 2},
    "summer": {"prep_min": 20, "buffer_min": 5, "bus_warn_min": 3, "walk_extra_min": 0}
  }'::jsonb;

alter table public.commute_options
  add column interval_min smallint,   -- ручний інтервал, якщо немає ні GPS, ні розкладу
  add column ride_min smallint;       -- ручна тривалість поїздки (інакше — з розкладу)

-- Токен віджета: у базі лише SHA-256, сам токен показується один раз. Можна відкликати.
create table public.widget_tokens (
  id           bigint generated always as identity primary key,
  user_id      uuid not null default auth.uid() references auth.users on delete cascade,
  token_hash   text not null unique,
  label        text not null default 'Scriptable',
  created_at   timestamptz not null default now(),
  last_used_at timestamptz,
  revoked_at   timestamptz
);
alter table public.widget_tokens enable row level security;
create policy "own widget tokens" on public.widget_tokens for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
grant select, insert, update, delete on public.widget_tokens to authenticated;
grant all on public.widget_tokens to service_role;
grant usage, select on all sequences in schema public to authenticated, service_role;
