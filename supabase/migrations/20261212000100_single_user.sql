-- Застосунок лише для однієї людини: після першого облікового запису нові реєстрації відхиляються.
create function public.only_one_user() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from auth.users) then
    raise exception 'Реєстрацію закрито';
  end if;
  return new;
end $$;

revoke execute on function public.only_one_user() from public, anon, authenticated;

create trigger only_one_user before insert on auth.users
  for each row execute function public.only_one_user();
