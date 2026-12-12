-- Етап 4: дані транспорту (GTFS, лише потрібне), дім, корпуси, маршрути до корпусів.

-- ---------- GTFS (пише лише імпорт у GitHub Actions через service role) ----------
create table public.gtfs_stops (
  stop_id text primary key,
  code    text,
  name    text not null,
  descr   text,
  lat     double precision not null,
  lon     double precision not null
);

create table public.gtfs_routes (
  route_id   text primary key,
  short_name text not null,
  long_name  text,
  type       smallint
);

-- Лише маршрути з моїх варіантів дороги.
create table public.gtfs_trips (
  trip_id      text primary key,
  route_id     text not null,
  service_id   text not null,
  direction_id smallint,
  shape_id     text,
  headsign     text
);
create index gtfs_trips_route_idx on public.gtfs_trips (route_id);

create table public.gtfs_stop_times (
  trip_id       text not null,
  stop_sequence int not null,
  stop_id       text not null,
  arrival_sec   int not null,          -- секунди від півночі дня рейсу (може бути > 86400)
  primary key (trip_id, stop_sequence)
);
create index gtfs_stop_times_stop_idx on public.gtfs_stop_times (stop_id, arrival_sec);

create table public.gtfs_calendar (
  service_id text primary key,
  days       smallint[] not null,       -- 1 = понеділок … 7 = неділя
  start_date date not null,
  end_date   date not null
);

create table public.gtfs_shapes (
  shape_id text primary key,
  route_id text not null,
  coords   jsonb not null               -- [[lat, lon], …], спрощено
);

create table public.gtfs_meta (
  key   text primary key,
  value text not null
);

-- ---------- Мої місця й дорога ----------
create table public.places (
  user_id uuid not null default auth.uid() references auth.users on delete cascade,
  code    text not null,                -- 'home' або літера корпусу: 'Б', 'Т', 'Е'…
  name    text not null,
  address text,
  lat     double precision,
  lon     double precision,
  primary key (user_id, code)
);

create table public.commute_options (
  id             bigint generated always as identity primary key,
  user_id        uuid not null default auth.uid() references auth.users on delete cascade,
  building       text not null,         -- літера корпусу
  board_stop_id  text not null,
  alight_stop_id text not null,
  route_ids      text[] not null,       -- gtfs route_id
  walk_to_min    smallint not null default 5,   -- дім → зупинка посадки
  walk_from_min  smallint not null default 5,   -- зупинка висадки → аудиторія
  priority       smallint not null default 0,
  enabled        boolean not null default true,
  note           text
);
create index commute_options_user_idx on public.commute_options (user_id, building);

-- ---------- RLS і права ----------
alter table public.gtfs_stops enable row level security;
alter table public.gtfs_routes enable row level security;
alter table public.gtfs_trips enable row level security;
alter table public.gtfs_stop_times enable row level security;
alter table public.gtfs_calendar enable row level security;
alter table public.gtfs_shapes enable row level security;
alter table public.gtfs_meta enable row level security;
alter table public.places enable row level security;
alter table public.commute_options enable row level security;

create policy "read gtfs stops" on public.gtfs_stops for select to authenticated using (true);
create policy "read gtfs routes" on public.gtfs_routes for select to authenticated using (true);
create policy "read gtfs trips" on public.gtfs_trips for select to authenticated using (true);
create policy "read gtfs stop times" on public.gtfs_stop_times for select to authenticated using (true);
create policy "read gtfs calendar" on public.gtfs_calendar for select to authenticated using (true);
create policy "read gtfs shapes" on public.gtfs_shapes for select to authenticated using (true);
create policy "read gtfs meta" on public.gtfs_meta for select to authenticated using (true);
create policy "own places" on public.places for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy "own commute" on public.commute_options for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

grant select on public.gtfs_stops, public.gtfs_routes, public.gtfs_trips, public.gtfs_stop_times,
  public.gtfs_calendar, public.gtfs_shapes, public.gtfs_meta to authenticated;
grant select, insert, update, delete on public.places, public.commute_options to authenticated;
grant all on public.gtfs_stops, public.gtfs_routes, public.gtfs_trips, public.gtfs_stop_times,
  public.gtfs_calendar, public.gtfs_shapes, public.gtfs_meta, public.places, public.commute_options to service_role;
grant usage, select on all sequences in schema public to service_role, authenticated;

-- Які маршрути потрібні імпорту (без даних користувача, лише id маршрутів).
create function public.needed_route_ids() returns text[]
language sql stable security definer set search_path = '' as $$
  select coalesce(array_agg(distinct r), '{}') from public.commute_options, unnest(route_ids) r where enabled;
$$;
revoke execute on function public.needed_route_ids() from public, anon, authenticated;
grant execute on function public.needed_route_ids() to service_role;
