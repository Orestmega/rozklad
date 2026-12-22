// Заняття: постійний розклад, вибір «ходжу» і картка заняття на лінії дня. Спільне для «Сьогодні» й «Тижня».
import { S, sb, ui, esc, icon, hm, minutes, toast, toggle, kyivToday, mondayOf, DOW2 } from "./core.js";
import { subjectIcon } from "./lib/icons.js";
import { weekTemplate, lessonState, suggest, typeShort, groupName, teacherShort } from "./lib/week.js";

export const template = () => weekTemplate([...S.past, ...S.lessons], kyivToday());
export const attends = (l) => S.rules.get(l.rule_key) === true;

/** "new" буває лише в чинному розкладі: старі пари, про які ніколи не питали, просто вимкнені. */
export function stateOf(l) {
  const st = lessonState(S.rules, l);
  return st === "new" && l.date < mondayOf(kyivToday()) ? "off" : st;
}
export const freshLessons = () => template().filter((l) => stateOf(l) === "new");

// Кому потрібно знати, що вибір змінився (перерахувати дорогу).
export const onDecide = new Set();

async function save(rows, before) {
  const { error } = await sb.from("attendance_rules").upsert(rows.map((r) => ({ ...r, auto: false, updated_at: new Date().toISOString() })));
  if (error) {
    for (const [k, v] of before) v === undefined ? S.rules.delete(k) : S.rules.set(k, v);
    ui.render();
    toast("Не вдалося зберегти");
  }
  ui.saveCache?.();
  for (const f of onDecide) f();
}

/** Рішення раз і назавжди (поки сам не зміниш). */
export function decide(l, attend) {
  const before = [[l.rule_key, S.rules.get(l.rule_key)]];
  S.rules.set(l.rule_key, attend);
  ui.render();
  return save([{ rule_key: l.rule_key, attend }], before);
}

/** Багато нових одразу (новий семестр): розставити за підгрупою. Спец. і збірні лишаються на вибір. */
export function fillBySubgroup() {
  const rows = freshLessons().map((l) => ({ rule_key: l.rule_key, attend: suggest(l, S.settings.subgroup) })).filter((r) => r.attend !== null);
  if (!rows.length) return toast("Тут лише збірні й спецпідгрупи — вибери сам");
  const before = rows.map((r) => [r.rule_key, S.rules.get(r.rule_key)]);
  for (const r of rows) S.rules.set(r.rule_key, r.attend);
  ui.render();
  return save(rows, before);
}

/** Нейтральний перемикач: кружок посередині, доки не потягнеш його в один із боків. */
const tri = (l) => `<div class="tri" role="group" aria-label="Ходиш на це заняття?">
  <button data-action="decide" data-v="0" data-k="${esc(l.rule_key)}">Не ходжу</button><i></i>
  <button data-action="decide" data-v="1" data-k="${esc(l.rule_key)}">Ходжу</button></div>`;

const control = (l, st) => (st === "new" ? tri(l) : toggle("attend", st === "on", `data-k="${esc(l.rule_key)}"`, `Ходжу: ${l.subject}`));

/** Зупинка на лінії дня. plain — без перемикача, day — із днем тижня. */
export function lessonItem(l, { plain = false, day = false } = {}) {
  const st = plain ? "on" : stateOf(l);
  const g = groupName(l.subgroup);
  const other = st === "new" && suggest(l, S.settings.subgroup) === false;
  const info = [`<b>${esc(l.room || "аудиторія невідома")}</b>`, ...[typeShort(l.type), teacherShort(l.teacher)].filter(Boolean).map((x) => `<span>${esc(x)}</span>`)].join(" ");
  return `<li class="les" data-state="${st}" data-key="${esc(l.rule_key)}">
    <span class="node">${subjectIcon(l.subject)}</span>
    <div class="card">
      <div class="body">
        <p class="when">${st === "new" ? "<em>Нове</em>" : ""}<b>${day ? DOW2[l.dow] + ", " : ""}${hm(l.start_time)} – ${hm(l.end_time)}</b>${g ? `<span class="g">${esc(g)}${other ? ", не твоя" : ""}</span>` : ""}</p>
        <h3>${esc(l.subject)}</h3>
        <div class="fold" data-open="${st !== "off"}"><div><p class="info">${info}</p></div></div>
      </div>
      ${plain ? "" : control(l, st)}
    </div>
  </li>`;
}

/** Перехід між корпусами — пунктирний відрізок лінії. */
export function hop(prev, next) {
  if (!prev?.building || !next.building || prev.building === next.building) return "";
  const gap = minutes(next.start_time) - minutes(prev.end_time);
  const far = [prev.building, next.building].sort().join("") === "БТ";
  const tight = far ? gap <= 20 : gap < 10;   // Б–Т пішки 15–20 хв: рівно 20 — це вже впритул
  return `<li class="hop${tight ? " tight" : ""}" data-key="hop-${esc(prev.rule_key)}"><span class="node">${icon("walk")}</span><p>${esc(prev.building)} → ${esc(next.building)}, ${gap} хв на перехід${far ? ", пішки 15–20" : ""}</p></li>`;
}

export const byRule = (key) => template().find((l) => l.rule_key === key);

/** Кружок спершу доїжджає до вибраного боку, а вже потім картка змінює вигляд. */
export function decideFrom(button) {
  const l = byRule(button.dataset.k), attend = button.dataset.v === "1";
  if (!l) return;
  const box = button.closest(".tri");
  box.dataset.go = button.dataset.v;
  setTimeout(() => decide(l, attend), matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 320);
}
