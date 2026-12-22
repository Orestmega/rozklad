// Постійний тижневий розклад і вибір «ходжу». Чиста логіка без мережі й DOM (браузер і тести в Node).

const DAY = 86400000;
const ms = (iso) => { const [y, m, d] = iso.split("-").map(Number); return Date.UTC(y, m - 1, d); };

/**
 * Для кожного дня тижня — заняття двох останніх опублікованих тижнів: дисципліни на вибір чергуються,
 * тож один тиждень показав би не все. Коли деканат ще нічого не виклав, лишається останній відомий розклад.
 * Старий семестр не змішується з новим: другий тиждень беремо, лише якщо він не далі ніж за два тижні.
 */
export function weekTemplate(lessons, today) {
  const byDow = new Map();
  for (const l of lessons) {
    const dates = byDow.get(l.dow) ?? byDow.set(l.dow, new Map()).get(l.dow);
    (dates.get(l.date) ?? dates.set(l.date, []).get(l.date)).push(l);
  }
  const out = [];
  for (const dates of byDow.values()) {
    const order = [...dates.keys()].sort().reverse();
    const take = order.slice(0, 2).filter((d) => ms(order[0]) - ms(d) <= 14 * DAY).sort();
    const byKey = new Map();
    for (const d of take) for (const l of dates.get(d)) {
      const prev = byKey.get(l.rule_key);
      // Представляє заняття найближча дата попереду, а якщо такої немає — остання минула (аудиторія могла змінитися).
      if (!prev || prev.date < today) byKey.set(l.rule_key, l);
    }
    out.push(...byKey.values());
  }
  return out.sort((a, b) => a.dow - b.dow || a.pair - b.pair || a.subgroup.localeCompare(b.subgroup, "uk") || a.subject.localeCompare(b.subject, "uk"));
}

/** Старіші заняття, які ще потрібні постійному розкладу: останні дві дати кожного дня тижня. */
export function keepRecent(lessons) {
  const dates = new Map();
  for (const l of lessons) (dates.get(l.dow) ?? dates.set(l.dow, new Set()).get(l.dow)).add(l.date);
  const keep = new Set([...dates.values()].flatMap((s) => [...s].sort().slice(-2)));
  return lessons.filter((l) => keep.has(l.date));
}

/** "on" — ходжу, "off" — не ходжу, "new" — ще не вирішено (ні ввімкнене, ні вимкнене). */
export function lessonState(rules, l) {
  if (!rules.has(l.rule_key)) return "new";
  return rules.get(l.rule_key) ? "on" : "off";
}

/** Підказка за підгрупою: true — твоє, false — інша підгрупа, null — вирішувати тобі (спец., збірна). */
export function suggest(l, subgroup) {
  if (l.subgroup === "") return true;
  if (/^\d+$/.test(l.subgroup)) return Number(l.subgroup) === Number(subgroup);
  return null;
}

// ---------- Тексти ----------
const TYPES = { "Л": "лекція", "Лаб": "лабораторна", "ПрС": "практична" };
export const typeName = (t) => TYPES[t] ?? (t || "").toLowerCase();
/** У рядку поруч із перемикачем місця мало. */
export const typeShort = (t) => ({ "Лаб": "лаб." })[t] ?? typeName(t);

const GROUPS = { "": "", "спец": "спецпідгрупа", "збірна": "збірна група" };
export const groupName = (g) => GROUPS[g] ?? `підгрупа ${g}`;

/** «зав. кафедрою Бабський Андрій Мирославович» → «Бабський А. М.» */
export function teacherShort(raw) {
  const w = (raw ?? "").split(/\s+/).filter((x) => /^[А-ЯІЇЄҐA-Z]/.test(x));
  if (!w.length) return (raw ?? "").trim();
  return [w[0], ...w.slice(1, 3).map((x) => x[0] + ".")].join("\u00a0");
}

/** «Університет (78)» → «Університет» */
export const stopShort = (name) => String(name ?? "").replace(/\s*\([\d-]+\)\s*$/, "");
