// Парсер розкладу dekanat.lnu.edu.ua. Без залежностей: працює і в Deno (Edge Function), і в Node (тести, GitHub Actions).

export const TIMETABLE_URL = "https://dekanat.lnu.edu.ua/cgi-bin/timetable.cgi?n=700";

// windows-1251 для кирилиці (те, що трапляється в назвах груп).
const CP1251_EXTRA = { "Ё": 0xa8, "ё": 0xb8, "Є": 0xaa, "є": 0xba, "І": 0xb2, "і": 0xb3, "Ї": 0xaf, "ї": 0xbf, "Ґ": 0xa5, "ґ": 0xb4 };

export function encodeCp1251Url(text) {
  let out = "";
  for (const ch of text) {
    const code = ch.codePointAt(0);
    let byte;
    if (code < 0x80) {
      if (/[A-Za-z0-9\-_.~]/.test(ch)) { out += ch; continue; }
      byte = code;
    } else if (code >= 0x410 && code <= 0x44f) byte = code - 0x410 + 0xc0;
    else if (ch in CP1251_EXTRA) byte = CP1251_EXTRA[ch];
    else throw new Error(`Символ «${ch}» не кодується в windows-1251`);
    out += "%" + byte.toString(16).toUpperCase().padStart(2, "0");
  }
  return out;
}

export function buildRequestBody(group, sdate, edate) {
  return `group=${encodeCp1251Url(group)}&sdate=${sdate}&edate=${edate}&n=700`;
}

const ENTITIES = { "&nbsp;": " ", "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#39;": "'", "&apos;": "'" };

function text(html) {
  return html
    .replace(/<[^>]*>/g, " ")
    .replace(/&[a-z#0-9]+;/gi, (e) => ENTITIES[e.toLowerCase()] ?? e)
    .replace(/ /g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function span(block, cls) {
  const m = block.match(new RegExp(`<span[^>]*class="${cls}"[^>]*>([\\s\\S]*?)</span>`, "i"));
  return m ? text(m[1]) : null;
}

export function normalizeSubgroup(raw) {
  if (!raw) return "";
  const s = raw.toLowerCase();
  const n = s.match(/підгр\.?\s*(\d+)/);
  if (n && !s.includes("спец")) return n[1];
  if (s.includes("спец")) return "спец";
  if (s.includes("збірна")) return "збірна";
  return s.replace(/[()]/g, "").trim();
}

export function buildingOf(room) {
  if (!room) return null;
  const m = room.match(/\/\s*([A-Za-zА-ЯІЇЄҐа-яіїєґ]+)\s*$/);
  return m ? m[1].toUpperCase() : null;
}

function parseBlock(block) {
  const subject = span(block, "p_name");
  const room = span(block, "room_name");
  if (!subject && !room) return null;
  const subgroupRaw = span(block, "gr2_name");
  return {
    subject: subject ?? "(без назви)",
    type: span(block, "p_type_name") ?? "",
    teacher: span(block, "t_name") ?? "",
    subgroup: normalizeSubgroup(subgroupRaw),
    subgroupRaw: subgroupRaw ?? "",
    room: room ?? "",
    building: buildingOf(room),
  };
}

/** Повертає { days: [{ date: "2026-12-14", dow: 1, lessons: [...] }] }. Порожній days = розклад не опубліковано. */
export function parseTimetable(html) {
  const days = [];
  const h4re = /<h4[^>]*>([\s\S]*?)<\/h4>/gi;
  const heads = [];
  let m;
  while ((m = h4re.exec(html))) {
    const d = text(m[1]).match(/^(\d{2})\.(\d{2})\.(\d{4})/);
    if (d) heads.push({ at: m.index, end: h4re.lastIndex, iso: `${d[3]}-${d[2]}-${d[1]}` });
  }
  heads.forEach((h, i) => {
    const chunk = html.slice(h.end, i + 1 < heads.length ? heads[i + 1].at : undefined);
    const table = chunk.match(/<table[\s\S]*?<\/table>/i);
    if (!table) return;
    const lessons = [];
    for (const tr of table[0].matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)) {
      const tds = [...tr[1].matchAll(/<td([^>]*)>([\s\S]*?)<\/td>/gi)];
      if (tds.length < 3) continue;
      const pair = parseInt(text(tds[0][2]), 10);
      const times = tds[1][2].match(/(\d{1,2}:\d{2})[\s\S]*?(\d{1,2}:\d{2})/);
      const cell = tds.find((t) => /rozklad-cell-text/.test(t[1])) ?? tds[2];
      if (!Number.isFinite(pair) || !times) continue;
      const blocks = cell[2].split(/<br\s*\/?>\s*<br\s*\/?>/i);
      for (const b of blocks) {
        const l = parseBlock(b);
        if (l) lessons.push({ pair, start: times[1].padStart(5, "0"), end: times[2].padStart(5, "0"), ...l });
      }
    }
    const [y, mo, da] = h.iso.split("-").map(Number);
    const dow = ((new Date(Date.UTC(y, mo - 1, da)).getUTCDay() + 6) % 7) + 1; // 1 = понеділок
    days.push({ date: h.iso, dow, lessons });
  });
  return { days };
}

/** Ключ правила «щотижня»: переживає оновлення розкладу. */
export function ruleKey(dow, l) {
  return [dow, l.pair, l.subject, l.type, l.subgroup].join("|");
}

/** Ключ конкретного заняття в конкретну дату. */
export function lessonId(date, l) {
  return [date, l.pair, l.subject, l.type, l.subgroup].join("|");
}

// ---- Дати в Europe/Kyiv ----
export function kyivToday(now = new Date()) {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Kyiv", year: "numeric", month: "2-digit", day: "2-digit" })
      .formatToParts(now).map((x) => [x.type, x.value]),
  );
  return `${p.year}-${p.month}-${p.day}`;
}

export function addDays(iso, n) {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

export function mondayOf(iso) {
  const [y, m, d] = iso.split("-").map(Number);
  const dow = (new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 6) % 7;
  return addDays(iso, -dow);
}

export const toDmy = (iso) => iso.split("-").reverse().join(".");
