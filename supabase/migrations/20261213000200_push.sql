-- Етап 6 (основа): підписки Web Push і журнал надісланого (без дублів).
create table public.push_subscriptions (
  id           bigint generated always as identity primary key,
  user_id      uuid not null default auth.uid() references auth.users on delete cascade,
  endpoint     text not null unique,
  p256dh       text not null,
  auth         text not null,
  user_agent   text,
  created_at   timestamptz not null default now(),
  last_ok_at   timestamptz,
  failures     int not null default 0
);

create table public.push_log (
  id       bigint generated always as identity primary key,
  user_id  uuid not null references auth.users on delete cascade,
  kind     text not null,               -- 'prepare', 'bus', 'leave', 'evening', 'test'
  ref      text not null,               -- напр. id заняття + дата; для test — час
  sent_at  timestamptz not null default now(),
  ok       boolean not null default true,
  detail   text,
  unique (user_id, kind, ref)
);

-- Повідомлення пише й читає лише Edge Function (service role); користувач бачить свої підписки.
alter table public.push_subscriptions enable row level security;
alter table public.push_log enable row level security;
create policy "own subscriptions read" on public.push_subscriptions for select to authenticated using (user_id = (select auth.uid()));
create policy "own push log read" on public.push_log for select to authenticated using (user_id = (select auth.uid()));
grant select on public.push_subscriptions, public.push_log to authenticated;
grant all on public.push_subscriptions, public.push_log to service_role;
grant usage, select on all sequences in schema public to service_role;
