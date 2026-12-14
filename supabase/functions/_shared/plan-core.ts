// План дня: наступна пара, яку пару планувати (перша вибрана; після великої перерви — якщо ввімкнено),
// і «коли виходити» для неї. Спільне для PWA, віджета й нагадувань.
import type { SupabaseClient } from "npm:@supabase/supabase-js@2.120.0";
import { planTrip, lessonsToPlan, activeSettings } from "./leave.js";
import { buildTransit } from "./transit-core.ts";
import { kyivToday, addDays } from "./timetable.js";
import { kyivEpoch, kyivSeconds } from "./kyivtime.js";

const toSec = (t: string) => { const [h, m, s] = t.split(":").map(Number); return h * 3600 + m * 60 + (s || 0); };
const dowOf = (iso: string) => { const [y, m, d] = iso.split("-").map(Number); return ((new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 6) % 7) + 1; };

export const DAY_DEFAULTS = { remind_prepare: true, remind_bus: true, remind_leave: false, evening_summary: false, route_after_break: false };

export async function loadUser(admin: SupabaseClient, userId: string, now = Date.now()) {
  const today = kyivToday(new Date(now));
  const [l, r, o, s, d, p] = await Promise.all([
    admin.from("lessons").select("*").gte("date", today).lte("date", addDays(today, 7)).is("removed_at", null).order("date").order("pair"),
    admin.from("attendance_rules").select("rule_key,attend").eq("user_id", userId),
    admin.from("attendance_overrides").select("lesson_id,attend").eq("user_id", userId).gte("lesson_id", today),
    admin.from("user_settings").select("*").eq("user_id", userId).maybeSingle(),
    admin.from("day_settings").select("*").eq("user_id", userId),
    admin.from("places").select("*").eq("user_id", userId),
  ]);
  const rules = new Map((r.data ?? []).map((x: any) => [x.rule_key, x.attend]));
  const overrides = new Map((o.data ?? []).map((x: any) => [x.lesson_id, x.attend]));
  const attended = (l.data ?? [])
    .filter((x: any) => x.type !== "ПрС" && (overrides.has(x.id) ? overrides.get(x.id) : rules.get(x.rule_key)) === true)
    .map((x: any) => ({
      id: x.id, date: x.date, dow: x.dow, pair: x.pair, subject: x.subject, type: x.type, room: x.room, building: x.building,
      startTime: x.start_time.slice(0, 5), endTime: x.end_time.slice(0, 5),
      start: kyivEpoch(x.date, toSec(x.start_time)), end: kyivEpoch(x.date, toSec(x.end_time)),
    }));
  // Одна пара в слоті (якщо раптом вибрано дві в одному часі — беремо першу).
  const seen = new Set<string>();
  const lessons = attended.filter((x: any) => !seen.has(x.date + x.pair) && seen.add(x.date + x.pair));
  const days = new Map((d.data ?? []).map((x: any) => [x.dow, x]));
  return { today, lessons, settingsRow: s.data, daySettings: (dow: number) => ({ ...DAY_DEFAULTS, ...(days.get(dow) ?? {}) }), places: p.data ?? [] };
}

export async function buildPlan(admin: SupabaseClient, userId: string, { now = Date.now(), withTransit = true, forceLessonId = null as string | null } = {}) {
  const u = await loadUser(admin, userId, now);
  const settings = activeSettings(u.settingsRow);
  const next = u.lessons.find((x: any) => x.end > now) ?? null;
  const day = next ? u.lessons.filter((x: any) => x.date === next.date) : [];

  // Ціль плану: найближча пара, для якої рахуємо дорогу з дому.
  let target: any = null;
  for (const date of [...new Set(u.lessons.map((x: any) => x.date))]) {
    const ds = u.daySettings(dowOf(date as string));
    const cands = lessonsToPlan(u.lessons.filter((x: any) => x.date === date), { afterBreak: ds.route_after_break });
    target = cands.find((x: any) => x.start > now) ?? null;
    if (target) break;
  }

  if (forceLessonId) {
    // Службова перевірка (лише із секретом сервера): порахувати план для конкретної пари.
    const { data: x } = await admin.from("lessons").select("*").eq("id", forceLessonId).maybeSingle();
    if (x) target = { id: x.id, date: x.date, dow: x.dow, pair: x.pair, subject: x.subject, type: x.type, room: x.room, building: x.building,
      startTime: x.start_time.slice(0, 5), endTime: x.end_time.slice(0, 5), start: kyivEpoch(x.date, toSec(x.start_time)), end: kyivEpoch(x.date, toSec(x.end_time)) };
  }
  let plan: any = null, gps: any = null, route: any = null;
  if (target && withTransit) {
    const place = u.places.find((p: any) => p.code === target.building);
    if (!target.building) plan = { status: "nobuilding" };
    else if (!place || place.lat == null) plan = { status: "noplace" };
    else {
      const startSec = toSec(target.startTime + ":00");
      const isToday = target.date === u.today;
      const fromSec = isToday ? Math.max(kyivSeconds(new Date(now)) - 300, startSec - 3 * 3600) : startSec - 3 * 3600;
      const tr = await buildTransit(admin, userId, { day: target.date, fromSec, toSec: startSec, limit: 120, building: target.building, withAlightOnly: true });
      gps = tr.gps;
      if (!tr.options.length) plan = { status: "noroute" };
      else {
        plan = planTrip({
          now, lessonStart: target.start, settings, gpsFresh: isToday && tr.gps.ok,
          options: tr.options.map((o: any) => ({ id: o.id, routes: o.routes, walkToMin: o.walkToMin, walkFromMin: o.walkFromMin, rideMin: o.rideMin, intervalMin: o.intervalMin, boardName: o.board.name, departures: o.departures })),
        });
        const opt = tr.options.find((o: any) => o.id === plan.rec?.optionId) ?? tr.options[0];
        route = { boardName: opt.board.name, alightName: opt.alight?.name, routes: opt.routes.map((r: any) => r.short) };
      }
    }
  }
  return { now, today: u.today, profile: u.settingsRow?.profile ?? "winter", settings, next, day, target, plan, gps, route };
}
