// Чи вийшла нова збірка сайту й чи можна перейти на неї непомітно. Мітку ?v= ставить scripts/build-web.mjs.
const QUIET = 2000;          // стільки мовчання після дотику вважаємо паузою
const RETRY = 10 * 60000;    // не частіше: запобіжник від перезавантажень по колу

/** Мітка збірки з розмітки сторінки; null — це не вона (немає мережі, помилка) або код не зібраний. */
export const buildOf = (html) => html.match(/src="app\.js\?v=([\w-]+)"/)?.[1] ?? null;

/** Сторінку щойно відкрили, її ще не торкалися, і цю збірку ми щойно не пробували. Усі часи в мс, tried — [мітка, час]. */
export function canReload({ next, now, opened, touched, tried }) {
  if (touched > Math.min(opened, now - QUIET)) return false;
  return !(tried?.[0] === next && now - tried[1] < RETRY);
}
