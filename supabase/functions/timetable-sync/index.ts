// Підтягує розклад на поточний і наступний тиждень і кладе в кеш.
// Виклики: pg_cron (заголовок x-cron-secret) або кнопка «Оновити» в PWA (JWT користувача).
// ?probe=1 — лише перевірити, чи сайт відповідає (нічого не пише).
import { createClient } from "npm:@supabase/supabase-js@2.120.0";
import {
  TIMETABLE_URL, buildRequestBody, parseTimetable, ruleKey, lessonId,
  kyivToday, mondayOf, addDays, toDmy,
} from "../_shared/timetable.js";

const GROUP = Deno.env.get("TIMETABLE_GROUP") ?? "ФЕС-31с";
const CRON_SECRET = Deno.env.get("CRON_SECRET");
const admin = createClient(
  Deno.env.get("SUPABASE_URL")!,
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
  { auth: { persistSession: false } },
);

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, GET, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });

async function authorize(req: Request): Promise<string | null> {
  if (CRON_SECRET && req.headers.get("x-cron-secret") === CRON_SECRET) return "cron";
  const token = req.headers.get("authorization")?.replace(/^Bearer\s+/i, "");
  if (!token) return null;
  const { data } = await admin.auth.getUser(token);
  return data.user ? "user" : null;
}

async function download(weekStart: string) {
  const res = await fetch(TIMETABLE_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: buildRequestBody(GROUP, toDmy(weekStart), toDmy(addDays(weekStart, 6))),
    signal: AbortSignal.timeout(25_000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const html = new TextDecoder("windows-1251").decode(await res.arrayBuffer());
  return { html, bytes: html.length };
}

async function syncWeek(weekStart: string, trigger: string) {
  const runStart = new Date().toISOString();
  const log = (status: string, lessons_count = 0, error: string | null = null) =>
    admin.from("timetable_fetches").insert({ week_start: weekStart, status, lessons_count, error, trigger });
  try {
    const { html } = await download(weekStart);
    const { days } = parseTimetable(html);
    const rows = days.flatMap((d) => d.lessons.map((l) => ({
      id: lessonId(d.date, l), date: d.date, dow: d.dow, pair: l.pair,
      start_time: l.start, end_time: l.end, subject: l.subject, type: l.type, teacher: l.teacher,
      subgroup: l.subgroup, subgroup_raw: l.subgroupRaw, room: l.room, building: l.building,
      rule_key: ruleKey(d.dow, l), last_seen_at: runStart, removed_at: null,
    })));
    if (days.length === 0) {
      // Порожня відповідь кеш не чіпає.
      await log("empty");
      return { weekStart, status: "empty" };
    }
    const seen = new Set<string>();
    const unique = rows.filter((r) => !seen.has(r.id) && seen.add(r.id));
    if (unique.length) {
      const { error } = await admin.from("lessons").upsert(unique, { onConflict: "id" });
      if (error) throw error;
    }
    // Заняття, що зникли з опублікованого тижня.
    const { error: delErr } = await admin.from("lessons").update({ removed_at: runStart })
      .gte("date", weekStart).lte("date", addDays(weekStart, 6))
      .lt("last_seen_at", runStart).is("removed_at", null);
    if (delErr) throw delErr;
    await log("ok", unique.length);
    return { weekStart, status: "ok", lessons: unique.length };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    await log("error", 0, msg);
    return { weekStart, status: "error", error: msg };
  }
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
  const url = new URL(req.url);
  const monday = mondayOf(kyivToday());
  const who = await authorize(req);
  if (!who) return json({ error: "unauthorized" }, 401);

  if (url.searchParams.get("probe") === "1") {
    const t0 = Date.now();
    try {
      const { html, bytes } = await download(monday);
      const { days } = parseTimetable(html);
      return json({ ok: true, ms: Date.now() - t0, bytes, days: days.map((d) => [d.date, d.lessons.length]) });
    } catch (e) {
      return json({ ok: false, ms: Date.now() - t0, error: String(e) }, 502);
    }
  }

  const results = [];
  for (const w of [monday, addDays(monday, 7)]) results.push(await syncWeek(w, who));
  return json({ ok: true, results });
});
