-- Нові заняття одразу отримують правило за підгрупою (auto = true); користувач лише виправляє.
alter table public.attendance_rules add column auto boolean not null default false;
