-- Для плану потрібні всі рейси за ~3 год до пари: два маршрути разом ходять кожні 4–5 хв, тож 40 замало.
create or replace function public.scheduled_departures(
  board text, alight text, routes text[], day date, from_sec int, to_sec int
) returns table (trip_id text, route_id text, dep_sec int, arr_sec int)
language sql stable set search_path = '' as $$
  select t.trip_id, t.route_id, b.arrival_sec, a.arrival_sec
  from public.gtfs_stop_times b
  join public.gtfs_trips t on t.trip_id = b.trip_id
  join public.gtfs_stop_times a on a.trip_id = b.trip_id and a.stop_id = alight and a.stop_sequence > b.stop_sequence
  join public.gtfs_calendar c on c.service_id = t.service_id
    and extract(isodow from day)::smallint = any (c.days) and day between c.start_date and c.end_date
  where b.stop_id = board and t.route_id = any (routes) and b.arrival_sec between from_sec and to_sec
  order by b.arrival_sec
  limit 150;
$$;

create or replace function public.scheduled_board_departures(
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
  limit 150;
$$;
