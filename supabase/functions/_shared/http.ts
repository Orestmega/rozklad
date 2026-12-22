// Спільне для HTTP-функцій: CORS, JSON і визначення користувача.
import type { SupabaseClient } from "npm:@supabase/supabase-js@2.120.0";

export const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info, x-widget-token",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};
export const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...CORS, "Content-Type": "application/json" } });

async function sha256hex(s: string) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Хто викликає: JWT користувача (PWA), токен віджета (Scriptable) або секрет cron (лише мої перевірки: тоді це чийсь перший-ліпший запис).
 * Повертає user_id або null.
 */
export async function userFromRequest(admin: SupabaseClient, req: Request, { allowWidget = false } = {}) {
  const secret = Deno.env.get("CRON_SECRET");
  if (secret && req.headers.get("x-cron-secret") === secret) {
    const { data } = await admin.from("user_settings").select("user_id").limit(1).maybeSingle();
    return data?.user_id ?? null;
  }
  const wt = req.headers.get("x-widget-token");
  if (allowWidget && wt) {
    const { data } = await admin.from("widget_tokens").select("id,user_id").eq("token_hash", await sha256hex(wt)).is("revoked_at", null).maybeSingle();
    if (!data) return null;
    await admin.from("widget_tokens").update({ last_used_at: new Date().toISOString() }).eq("id", data.id);
    return data.user_id;
  }
  const token = req.headers.get("authorization")?.replace(/^Bearer\s+/i, "");
  if (!token) return null;
  const { data } = await admin.auth.getUser(token);
  return data.user?.id ?? null;
}
