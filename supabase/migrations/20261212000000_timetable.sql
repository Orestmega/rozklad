-- Етап 2: кеш розкладу, вибір пар, налаштування днів.

-- Кеш розкладу (дані з сайту деканату). Пише лише Edge Function (service role).
create table public.lessons (
  id            text primary key,            -- дата|пара|предмет|тип|підгрупа
  date          date not null,
  dow           smallint not null check (dow between 1 and 7),
  pair          smallint not null,
  start_time    time not null,
  end_time      time not null,
  subject       text not null,
  type          text not null default '',
  teacher       text not null default '',
  subgroup      text not null default '',     -- '' вся група, '1', '2', 'спец', 'збірна'
  subgroup_raw  text not null default '',
  room          text not null default '',
  building      text,
  rule_key      text not null,                -- день тижня|пара|предмет|тип|підгрупа
  first_seen_at timestamptz not null default now(),
  last_seen_at  timestamptz not null default now(),
  removed_at    timestamptz                   -- зникло з розкладу при наступному оновленні
);
create index lessons_date_idx on public.lessons (date);
create index lessons_rule_key_idx on public.lessons (rule_key);

-- Журнал оновлень: «оновлено о …», «розклад ще не опубліковано».
create table public.timetable_fetches (
  id            bigint generated always as identity primary key,
  fetched_at    timestamptz not null default now(),
  week_start    date not null,
  status        text not null check (status in ('ok', 'empty', 'error')),
  lessons_count int not null default 0,
  error         text,
  trigger       text not null default 'cron'
);
create index timetable_fetches_week_idx on public.timetable_fetches (week_start, fetched_at desc);

-- «Ходжу щотижня»: прив'язка до (день тижня, пара, предмет, тип, підгрупа).
create table public.attendance_rules (
  user_id    uuid not null default auth.uid() references auth.users on delete cascade,
  rule_key   text not null,
  attend     boolean not null,
  updated_at timestamptz not null default now(),
  primary key (user_id, rule_key)
);

-- «Тільки цього тижня»: конкретне заняття в конкретну дату. Має пріоритет над правилом.
create table public.attendance_overrides (
  user_id    uuid not null default auth.uid() references auth.users on delete cascade,
  lesson_id  text not null,
  attend     boolean not null,
  updated_at timestamptz not null default now(),
  primary key (user_id, lesson_id)
);

create table public.user_settings (
  user_id    uuid primary key default auth.uid() references auth.users on delete cascade,
  subgroup   smallint not null default 1,
  updated_at timestamptz not null default now()
);

-- Які нагадування приходять у кожен день тижня.
create table public.day_settings (
  user_id            uuid not null default auth.uid() references auth.users on delete cascade,
  dow                smallint not null check (dow between 1 and 7),
  remind_prepare     boolean not null default true,   -- «час збиратися»
  remind_bus         boolean not null default true,   -- «автобус наближається»
  remind_leave       boolean not null default false,  -- «виходь»
  evening_summary    boolean not null default false,  -- «вечірній підсумок»
  route_after_break  boolean not null default false,  -- рахувати дорогу з дому для пар після великої перерви
  primary key (user_id, dow)
);

-- RLS
alter table public.lessons enable row level security;
alter table public.timetable_fetches enable row level security;
alter table public.attendance_rules enable row level security;
alter table public.attendance_overrides enable row level security;
alter table public.user_settings enable row level security;
alter table public.day_settings enable row level security;

create policy "read lessons" on public.lessons for select to authenticated using (true);
create policy "read fetches" on public.timetable_fetches for select to authenticated using (true);

create policy "own rules" on public.attendance_rules for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy "own overrides" on public.attendance_overrides for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy "own settings" on public.user_settings for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy "own day settings" on public.day_settings for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

-- Проєкт створено без автоматичних грантів для API, тому даємо лише потрібне.
revoke all on public.lessons, public.timetable_fetches from anon;
revoke all on public.attendance_rules, public.attendance_overrides, public.user_settings, public.day_settings from anon;
grant select on public.lessons, public.timetable_fetches to authenticated;
grant select, insert, update, delete on public.attendance_rules, public.attendance_overrides, public.user_settings, public.day_settings to authenticated;
grant all on public.lessons, public.timetable_fetches, public.attendance_rules, public.attendance_overrides, public.user_settings, public.day_settings to service_role;
grant usage, select on all sequences in schema public to service_role;
