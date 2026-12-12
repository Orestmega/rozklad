-- Варіант дороги може бути без зупинки висадки (напр. 11/23 з пересадкою, яку не враховуємо):
-- тоді показуємо лише, коли автобус підійде на зупинку посадки.
alter table public.commute_options alter column alight_stop_id drop not null;

create function public.scheduled_board_departures(
  board text, routes text[], day date, from_sec int, to_sec int
) returns table (trip_id text, route_id text, dep_sec int)
language sql stable set search_path = '' as $$
  select t.trip_id, t.route_id, b.arrival_sec
  from public.gtfs_stop_times b
  join public.gtfs_trips t on t.trip_id = b.trip_id
  join public.gtfs_calendar c on c.service_id = t.service_id
    and extract(isodow from day)::smallint = any (c.days) and day between c.start_date and c.end_date
  where b.stop_id = board and t.route_id = any (routes) and b.arrival_sec between from_sec and to_sec
  order by b.arrival_sec
  limit 40;
$$;
grant execute on function public.scheduled_board_departures(text, text[], date, int, int) to authenticated, service_role;
