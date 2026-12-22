-- Реєстрація для інших. Дані в кожного свої: це вже забезпечують правила доступу (user_id = auth.uid()).
drop function public.only_one_user() cascade;      -- разом із тригером, що пускав лише першого
drop function public.account_exists();

-- Межі, щоб чужі люди чи боти не забили безкоштовну базу: скільки входів, скільки записів у кожного і які завбільшки.
create function public.can_register() returns boolean
language sql stable security definer set search_path = '' as $$
  select count(*) < 30 from auth.users;
$$;
revoke execute on function public.can_register() from public;
grant execute on function public.can_register() to anon, authenticated;

create function public.limit_users() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if not public.can_register() then raise exception 'Реєстрацію закрито'; end if;
  return new;
end $$;

create function public.limit_rows() returns trigger
language plpgsql security definer set search_path = '' as $$
declare n int;
begin
  if octet_length(new::text) > 8000 then raise exception 'Завеликий запис'; end if;
  if tg_op = 'INSERT' then
    execute format('select count(*) from public.%I where user_id = $1', tg_table_name) into n using new.user_id;
    if n >= tg_argv[0]::int then raise exception 'Забагато записів'; end if;
  end if;
  return new;
end $$;

-- Корпуси з їхніми місцями спільні, тож новій людині не треба позначати їх самій.
create table public.buildings (
  code    text primary key,
  name    text not null,
  address text,
  lat     double precision,
  lon     double precision
);
alter table public.buildings enable row level security;     -- без політик: читає лише тригер нижче
revoke all on public.buildings from anon, authenticated;
insert into public.buildings
  select distinct on (code) code, name, address, lat, lon from public.places where code <> 'home' order by code, (lat is null);

create function public.welcome_user() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.places (user_id, code, name, address, lat, lon) select new.id, code, name, address, lat, lon from public.buildings;
  return new;
end $$;

revoke execute on function public.limit_users(), public.limit_rows(), public.welcome_user() from public, anon, authenticated;
create trigger limit_users before insert on auth.users for each row execute function public.limit_users();
create trigger welcome_user after insert on auth.users for each row execute function public.welcome_user();
create trigger limit_rows before insert or update on public.places for each row execute function public.limit_rows('30');
create trigger limit_rows before insert or update on public.commute_options for each row execute function public.limit_rows('30');
create trigger limit_rows before insert or update on public.widget_tokens for each row execute function public.limit_rows('50');
create trigger limit_rows before insert or update on public.push_subscriptions for each row execute function public.limit_rows('20');
create trigger limit_rows before insert or update on public.user_settings for each row execute function public.limit_rows('10');
create trigger limit_rows before insert or update on public.attendance_rules for each row execute function public.limit_rows('3000');
create trigger limit_rows before insert or update on public.attendance_overrides for each row execute function public.limit_rows('3000');
create trigger limit_rows before insert or update on public.push_log for each row execute function public.limit_rows('3000');
