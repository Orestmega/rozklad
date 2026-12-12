-- Екран входу: показати «Увійти», якщо обліковий запис уже створено, інакше «Створити».
create function public.account_exists() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from auth.users);
$$;
revoke execute on function public.account_exists() from public;
grant execute on function public.account_exists() to anon, authenticated;
