// «Коли виходити» для PWA і віджета Scriptable (та сама функція; віджет — з окремим токеном).
import { createClient } from "npm:@supabase/supabase-js@2.120.0";
import { buildPlan } from "../_shared/plan-core.ts";
import { CORS, json, userFromRequest } from "../_shared/http.ts";

const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
  const userId = await userFromRequest(admin, req, { allowWidget: true });
  if (!userId) return json({ error: "unauthorized" }, 401);
  try {
    const isServer = req.headers.get("x-cron-secret") === Deno.env.get("CRON_SECRET");
    const force = isServer ? new URL(req.url).searchParams.get("lesson") : null;
    return json(await buildPlan(admin, userId, { forceLessonId: force }));
  } catch (e) {
    return json({ error: String(e) }, 500);
  }
});
