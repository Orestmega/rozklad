// Час у Europe/Kyiv з урахуванням переходу на літній час.

/** Зсув Києва від UTC у хвилинах для моменту t (120 узимку, 180 улітку). */
export function kyivOffsetMin(t = new Date()) {
  const s = new Intl.DateTimeFormat("en-US", { timeZone: "Europe/Kyiv", timeZoneName: "longOffset" })
    .formatToParts(t).find((p) => p.type === "timeZoneName").value; // "GMT+02:00"
  const m = s.match(/GMT([+-])(\d{2}):(\d{2})/);
  return m ? (m[1] === "-" ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3])) : 0;
}

/** Епоха (мс) місцевого часу Києва: дата ISO + секунди від півночі (можуть бути > 86400). */
export function kyivEpoch(isoDate, sec = 0) {
  const [y, m, d] = isoDate.split("-").map(Number);
  const guess = Date.UTC(y, m - 1, d) + sec * 1000;
  // Зсув беремо для самого моменту, тож переведення годинника обробляється правильно.
  let t = guess - kyivOffsetMin(new Date(guess)) * 60000;
  t = guess - kyivOffsetMin(new Date(t)) * 60000;
  return t;
}

/** Секунди від київської півночі для моменту t. */
export function kyivSeconds(t = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Kyiv", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" })
    .formatToParts(t).map((x) => [x.type, x.value]));
  return Number(p.hour) * 3600 + Number(p.minute) * 60 + Number(p.second);
}
