// Заставка: годинник, у якому секундна стрілка водить автобус колом. Коло безкінечне, тож застосунок відкривається тієї ж миті,
// коли готовий, — кінця анімації ніхто не чекає. Сам рух — у styles.css.
import { $, reduceMotion } from "./core.js";

const splash = $("#splash"), logo = $(".logo", splash);
/** Той самий знак для екрана входу. */
export const LOGO = logo.outerHTML;

/** Чекає на дані, але не довше за patience: далі й так видно, що саме ще вантажиться. */
export const settle = (ready, patience = 1500) => Promise.race([ready, new Promise((r) => setTimeout(r, patience))]);

/** Відкриває застосунок; show малює перший екран. Крізь циферблат — лише коли знак уже на екрані, інакше просто одразу. */
export function reveal(show) {
  const seen = getComputedStyle(logo).opacity > 0.1;
  if (!seen || !document.startViewTransition || reduceMotion.matches || document.hidden) {
    show();
    if (!seen) return splash.remove();
    splash.classList.add("gone");
    return void setTimeout(() => splash.remove(), 250);
  }
  const box = logo.getBoundingClientRect();
  const x = box.x + box.width / 2, y = box.y + box.height / 2;
  const far = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y)), big = Math.min(12, (far * 2.2) / box.width);
  const move = (frames, name) => document.documentElement.animate(frames, { duration: 420, easing: "cubic-bezier(0.45, 0, 0.2, 1)", fill: "both", pseudoElement: `::view-transition-${name}(root)` });
  document.startViewTransition(() => { splash.remove(); show(); }).ready.then(() => {
    move({ transform: ["none", `scale(${big})`], transformOrigin: [`${x}px ${y}px`, `${x}px ${y}px`] }, "old");
    // Першу половину дороги коло росте всередині циферблата, а далі відкриває все.
    move({ clipPath: [0, box.width * 0.27 * (1 + big) / 2, far].map((r) => `circle(${r}px at ${x}px ${y}px)`) }, "new");
  }).catch(() => {});
}
