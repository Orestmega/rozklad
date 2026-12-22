// Текст push про нові заняття. Чиста логіка: працює в Deno (функція) і Node (тести).
const DOW = ["", "пн", "вт", "ср", "чт", "пт", "сб", "нд"];

/** lessons — рядки таблиці lessons, яких раніше не було. Повертає null, якщо повідомляти нема про що. */
export function freshNote(lessons) {
  const list = [...new Map(lessons.filter((l) => l.type !== "ПрС").map((l) => [l.rule_key, l])).values()];
  if (!list.length) return null;
  const url = "https://orestmega.github.io/rozklad/#week";
  const ref = list.map((l) => l.rule_key).sort().join(";").slice(0, 900);
  if (list.length > 1) {
    return { ref, url, title: `Нових занять у розкладі: ${list.length}`, body: `${list.slice(0, 2).map((l) => l.subject).join(", ")}${list.length > 2 ? " та інші" : ""}. Познач, на які ходиш.` };
  }
  const [l] = list;
  return { ref, url, title: `Нове заняття: ${l.subject}`, body: `${DOW[l.dow]}, ${l.start_time.slice(0, 5)}${l.room ? `, ${l.room}` : ""}. Ходиш? Воно чекає на твоє рішення.` };
}
