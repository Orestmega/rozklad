// Локальне демо без Supabase: dist/ + фейковий клієнт із розкладом із tests/fixtures. Лише для розробки.
import { cpSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { parseTimetable, ruleKey, lessonId, kyivToday, mondayOf, addDays } from "../supabase/functions/_shared/timetable.js";

const demo = new URL("../demo/", import.meta.url);
rmSync(demo, { recursive: true, force: true });
cpSync(new URL("../dist/", import.meta.url), demo, { recursive: true });

const html = new TextDecoder("windows-1251").decode(readFileSync(new URL("../tests/fixtures/fes31_2026-12-14.html", import.meta.url)));
const { days } = parseTimetable(html);
const mon = mondayOf(kyivToday());
const rows = [];
for (const shift of [0, 7]) for (const d of days) {
  const date = addDays(mon, d.dow - 1 + shift);
  for (const l of d.lessons) rows.push({ id: lessonId(date, l), date, dow: d.dow, pair: l.pair, start_time: l.start + ":00", end_time: l.end + ":00",
    subject: l.subject, type: l.type, teacher: l.teacher, subgroup: l.subgroup, subgroup_raw: l.subgroupRaw, room: l.room, building: l.building, rule_key: ruleKey(d.dow, l) });
}
const rules = rows.filter((r) => r.subgroup === "" || r.subgroup === "1").map((r) => ({ rule_key: r.rule_key, attend: true }))
  .concat(rows.filter((r) => r.subgroup === "2").map((r) => ({ rule_key: r.rule_key, attend: false })));
const db = {
  lessons: rows, attendance_rules: [...new Map(rules.map((r) => [r.rule_key, r])).values()], attendance_overrides: [],
  user_settings: { user_id: "demo", subgroup: 1 },
  timetable_fetches: [{ week_start: mon, status: "ok", fetched_at: new Date().toISOString() }, { week_start: addDays(mon, 7), status: "ok", fetched_at: new Date().toISOString() }],
};
writeFileSync(new URL("fake-supabase.js", demo), `
const DB = ${JSON.stringify(db)};
function q(table) {
  const res = { data: DB[table], error: null };
  const p = new Proxy({}, { get: (_, k) => k === "then" ? (ok) => ok(res) : () => p });
  return p;
}
export function createClient() {
  return {
    from: q,
    rpc: async () => ({ data: true, error: null }),
    functions: { invoke: async () => ({ data: { results: [] }, error: null }) },
    auth: {
      getSession: async () => ({ data: { session: { user: { email: "demo@example.com" } } } }),
      onAuthStateChange: () => {}, signOut: async () => {},
    },
  };
}`);
const app = readFileSync(new URL("app.js", demo), "utf8").replace(/https:\/\/esm\.sh\/@supabase\/supabase-js@[\d.]+/, "./fake-supabase.js");
writeFileSync(new URL("app.js", demo), app);
writeFileSync(new URL("sw.js", demo), "// без кешу в демо\n");
console.log("demo ok:", rows.length, "lessons");
