// Транспорт для карти PWA: живі автобуси моїх маршрутів (або всі, ?all=1) і найближчі відправлення.
import { createClient } from "npm:@supabase/supabase-js@2.120.0";
import { buildTransit } from "../_shared/transit-core.ts";
import { CORS, json, userFromRequest } from "../_shared/http.ts";

const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
  const userId = await userFromRequest(admin, req);
  if (!userId) return json({ error: "unauthorized" }, 401);
  try {
    return json(await buildTransit(admin, userId, { all: new URL(req.url).searchParams.get("all") === "1" }));
  } catch (e) {
    return json({ error: String(e) }, 500);
  }
});
