# Розклад

Особистий PWA: пари ФЕС-31с (ЛНУ) з вибором «ходжу», а згодом «коли виходити» з живими автобусами Львова, push-нагадування та віджет Scriptable.

- `web/` — PWA (GitHub Pages), без збирання; `scripts/build-web.mjs` додає спільний парсер.
- `supabase/functions/_shared/timetable.js` — парсер розкладу (Deno і Node).
- `supabase/functions/timetable-sync` — оновлення розкладу (pg_cron двічі на день і кнопка «Оновити»).
- `supabase/migrations` — схема з RLS.
- `tests/` — `npm test`.

Секрети (service_role, VAPID, CRON_SECRET, домашня адреса) у репозиторії не зберігаються.

Дані: розклад — dekanat.lnu.edu.ua; транспорт — відкриті дані Львова (GTFS, CC BY 4.0).
