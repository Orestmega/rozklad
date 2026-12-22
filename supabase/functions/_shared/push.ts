// Надсилання Web Push (VAPID, RFC 8291/8292) через jsr:@negrel/webpush — бібліотека на Web Crypto, працює в Deno.
// Формат вмісту — Declarative Web Push (iOS 18.4+ показує сам), а service worker теж уміє його показати.
import * as webpush from "jsr:@negrel/webpush@0.5.0";
import type { SupabaseClient } from "npm:@supabase/supabase-js@2.120.0";

let server: webpush.ApplicationServer | null = null;
async function appServer() {
  if (server) return server;
  const keys = await webpush.importVapidKeys(JSON.parse(Deno.env.get("VAPID_KEYS")!), { extractable: false });
  server = await webpush.ApplicationServer.new({ contactInformation: Deno.env.get("VAPID_SUBJECT") ?? "https://github.com/Orestmega/rozklad", vapidKeys: keys });
  return server;
}

export const APP_URL = "https://orestmega.github.io/rozklad/";

export interface Note { title: string; body: string; url?: string; tag?: string; ttl?: number }

export function payload(n: Note) {
  return JSON.stringify({
    web_push: 8030,
    notification: { title: n.title, body: n.body, navigate: n.url ?? APP_URL + "#today", tag: n.tag, silent: false },
  });
}

/** Хто ввімкнув сповіщення хоч на одному пристрої. */
export async function subscribers(admin: SupabaseClient) {
  const { data } = await admin.from("push_subscriptions").select("user_id");
  return [...new Set((data ?? []).map((s: any) => s.user_id as string))];
}

/** Надсилає всім підпискам користувача. Мертві підписки (404/410) видаляє. */
export async function sendToUser(admin: SupabaseClient, userId: string, n: Note) {
  const { data: subs } = await admin.from("push_subscriptions").select("*").eq("user_id", userId);
  const srv = await appServer();
  const results = [];
  for (const s of subs ?? []) {
    try {
      await srv.subscribe({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } })
        .pushTextMessage(payload(n), { urgency: "high" as webpush.Urgency, ttl: n.ttl ?? 900, topic: n.tag?.slice(0, 32) });
      await admin.from("push_subscriptions").update({ last_ok_at: new Date().toISOString(), failures: 0 }).eq("id", s.id);
      results.push({ id: s.id, ok: true });
    } catch (e) {
      const gone = e instanceof webpush.PushMessageError && e.isGone();
      if (gone) await admin.from("push_subscriptions").delete().eq("id", s.id);
      else await admin.from("push_subscriptions").update({ failures: (s.failures ?? 0) + 1 }).eq("id", s.id);
      results.push({ id: s.id, ok: false, gone, error: String(e).slice(0, 200) });
    }
  }
  return results;
}
