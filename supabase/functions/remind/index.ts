// Нагадування: pg_cron викликає щохвилини. «Час збиратися», «автобус наближається» (лише з GPS),
// за бажанням «виходь» і «вечірній підсумок». Без дублів: спершу запис у push_log (унікальний), потім надсилання.
import { createClient } from "npm:@supabase/supabase-js@2.120.0";
import { buildPlan, loadUser } from "../_shared/plan-core.ts";
import { sendToUser, subscribers, type Note } from "../_shared/push.ts";
import { CORS, json } from "../_shared/http.ts";
import { kyivSeconds } from "../_shared/kyivtime.js";
import { addDays } from "../_shared/timetable.js";

const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const MIN = 60000;
const clock = (ms: number) => new Intl.DateTimeFormat("uk-UA", { timeZone: "Europe/Kyiv", hour: "2-digit", minute: "2-digit" }).format(new Date(ms));
const dowOf = (iso: string) => { const [y, m, d] = iso.split("-").map(Number); return ((new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 6) % 7) + 1; };

async function once(userId: string, kind: string, ref: string, note: Note) {
  const { error } = await admin.from("push_log").insert({ user_id: userId, kind, ref });
  if (error) return { kind, skipped: true };           // уже надсилали
  const res = await sendToUser(admin, userId, note);
  const ok = res.some((r) => r.ok);
  await admin.from("push_log").update({ ok, detail: JSON.stringify(res).slice(0, 400) }).eq("user_id", userId).eq("kind", kind).eq("ref", ref);
  return { kind, sent: ok, subs: res.length };
}

async function remind(userId: string, now: number) {
  const sec = kyivSeconds(new Date(now));
  const actions: unknown[] = [];

  // Дешева перевірка без транспорту: чи є що нагадувати найближчим часом.
  const light = await buildPlan(admin, userId, { now, withTransit: false });
  const t = light.target;
  const soon = t && t.date === light.today && t.start - now <= 3 * 3600 * 1000;
  const evening = sec >= 20 * 3600 && sec < 20 * 3600 + 10 * 60;
  if (!soon && !evening) return actions;

  if (soon) {
    const p = await buildPlan(admin, userId, { now });
    const u = await loadUser(admin, userId, now);
    const ds = u.daySettings(dowOf(t.date));
    const plan = p.plan;
    const where = `«${t.subject}» о ${t.startTime}${t.room ? ", " + t.room : ""}`;
    if (plan?.status === "ok" && plan.rec) {
      const r = plan.rec;
      const ride = `${r.route.replace(/^А/, "")} з ${r.boardName} о ${clock(r.dep)}`;
      const noGps = plan.mode === "gps" ? "" : " (за розкладом, без GPS)";
      if (ds.remind_prepare && now >= plan.prepareAt && now < plan.leaveAt + 2 * MIN) {
        actions.push(await once(userId, "prepare", t.id, { title: `Час збиратися · вийти о ${clock(plan.leaveAt)}`, body: `${ride}${noGps}. ${where}.`, tag: "prepare", ttl: 1800 }));
      }
      if (ds.remind_bus && r.source === "gps" && !r.turn && now >= plan.busWarnAt && now < r.dep) {
        const inMin = Math.max(0, Math.round((r.dep - now) / MIN));
        actions.push(await once(userId, "bus", t.id, { title: `Автобус ${r.route.replace(/^А/, "")} наближається`, body: `Буде на зупинці «${r.boardName}» о ${clock(r.dep)} (через ${inMin} хв). Виходь о ${clock(plan.leaveAt)}.`, tag: "bus", ttl: 600 }));
      }
      if (ds.remind_leave && now >= plan.leaveAt && now < plan.leaveAt + 5 * MIN) {
        actions.push(await once(userId, "leave", t.id, { title: "Виходь зараз", body: `${ride}. ${where}.`, tag: "leave", ttl: 600 }));
      }
    } else if (plan?.status === "late" && ds.remind_prepare && t.start - now <= 90 * MIN) {
      const r = plan.rec;
      actions.push(await once(userId, "prepare", t.id, {
        title: "Вчасно вже не встигаєш",
        body: r ? `Найшвидше: ${r.route.replace(/^А/, "")} з ${r.boardName} о ${clock(r.dep)}, на місці о ${clock(r.arrive)} (запізнення ~${plan.lateMin} хв). ${where}.` : where,
        tag: "prepare", ttl: 1800,
      }));
    }
  }

  if (evening) {
    const u = await loadUser(admin, userId, now);
    const tomorrow = addDays(u.today, 1);
    const ds = u.daySettings(dowOf(tomorrow));
    const first = u.lessons.find((x: any) => x.date === tomorrow);
    if (ds.evening_summary && first) {
      const count = u.lessons.filter((x: any) => x.date === tomorrow).length;
      actions.push(await once(userId, "evening", tomorrow, {
        title: `Завтра ${count} ${count === 1 ? "пара" : count < 5 ? "пари" : "пар"}, перша о ${first.startTime}`,
        body: `«${first.subject}»${first.room ? ", " + first.room : ""}. Час виходу підкажу зранку.`,
        tag: "evening", ttl: 3 * 3600,
      }));
    }
  }
  return actions;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
  const secret = Deno.env.get("CRON_SECRET");
  if (!secret || req.headers.get("x-cron-secret") !== secret) return json({ error: "unauthorized" }, 401);

  // Кожному своє: помилка в одного не лишає без нагадувань інших.
  const now = Date.now(), users = await subscribers(admin);
  const done = await Promise.all(users.map((id) => remind(id, now).catch((e) => { console.error("remind", e); return [{ error: String(e).slice(0, 200) }]; })));
  return json({ ok: true, users: users.length, actions: done.flat() });
});
