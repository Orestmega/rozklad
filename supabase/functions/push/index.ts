// Підписка на сповіщення і тестове сповіщення. Нагадування за розкладом надсилатиме окрема функція (pg_cron).
import { createClient } from "npm:@supabase/supabase-js@2.120.0";
import { sendToUser } from "../_shared/push.ts";

const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...CORS, "Content-Type": "application/json" } });

async function userFrom(req: Request) {
  const secret = Deno.env.get("CRON_SECRET");
  if (secret && req.headers.get("x-cron-secret") === secret) {
    const { data } = await admin.from("push_subscriptions").select("user_id").limit(1).maybeSingle();
    return data?.user_id ?? null;
  }
  const token = req.headers.get("authorization")?.replace(/^Bearer\s+/i, "");
  if (!token) return null;
  const { data } = await admin.auth.getUser(token);
  return data.user?.id ?? null;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
  const userId = await userFrom(req);
  if (!userId) return json({ error: "unauthorized" }, 401);
  const body = await req.json().catch(() => ({}));

  if (body.action === "subscribe") {
    const s = body.subscription;
    if (!s?.endpoint || !s?.keys?.p256dh || !s?.keys?.auth) return json({ error: "bad subscription" }, 400);
    const { error } = await admin.from("push_subscriptions").upsert(
      { user_id: userId, endpoint: s.endpoint, p256dh: s.keys.p256dh, auth: s.keys.auth, user_agent: req.headers.get("user-agent")?.slice(0, 200) },
      { onConflict: "endpoint" },
    );
    return error ? json({ error: error.message }, 500) : json({ ok: true });
  }

  if (body.action === "unsubscribe") {
    await admin.from("push_subscriptions").delete().eq("user_id", userId).eq("endpoint", body.endpoint ?? "");
    return json({ ok: true });
  }

  if (body.action === "test") {
    const time = new Intl.DateTimeFormat("uk-UA", { timeZone: "Europe/Kyiv", hour: "2-digit", minute: "2-digit" }).format(new Date());
    const results = await sendToUser(admin, userId, {
      title: "Сповіщення працюють ✓",
      body: `Тестове повідомлення о ${time}. Так приходитимуть «час збиратися» й «автобус наближається».`,
      tag: "test",
      ttl: 300,
    });
    await admin.from("push_log").insert({ user_id: userId, kind: "test", ref: new Date().toISOString(), ok: results.some((r) => r.ok), detail: JSON.stringify(results).slice(0, 500) });
    return json({ ok: results.some((r) => r.ok), results });
  }

  return json({ error: "unknown action" }, 400);
});
