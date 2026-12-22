// Заставка: іконка оживає. Автобус доїжджає до зупинки, і крізь циферблат відкривається застосунок.
import { $, reduceMotion } from "./core.js";

const splash = $("#splash");
/** Той самий знак для екрана входу. */
export const LOGO = $(".logo", splash).outerHTML;

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/** Перший відрізок: до зупинки. У прихованій вкладці анімації стоять, тож довго не чекаємо. */
function arrived() {
  const leg = splash.getAnimations?.({ subtree: true }).find((a) => a.animationName === "leg");
  return Promise.race([leg ? leg.finished : wait(500), wait(1200)]).catch(() => {});
}

/** Автобус на зупинці, а дані готові (або чекати на них уже досить: далі видно, що саме ще вантажиться). */
export const settle = (ready, patience = 1500) => Promise.all([arrived(), Promise.race([ready, wait(patience)])]);

/** Відкриває застосунок; show малює перший екран. */
export function reveal(show) {
  if (!document.startViewTransition || reduceMotion.matches || document.hidden) {
    show();
    splash.classList.add("gone");
    return void setTimeout(() => splash.remove(), 400);
  }
  const box = $(".logo", splash).getBoundingClientRect();
  const x = box.x + box.width / 2, y = box.y + box.height / 2;
  const far = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y)), big = Math.min(12, (far * 2.4) / box.width);
  const move = (frames, name) => document.documentElement.animate(frames, { duration: 620, easing: "cubic-bezier(0.65, 0, 0.2, 1)", fill: "both", pseudoElement: `::view-transition-${name}(root)` });
  document.startViewTransition(() => { splash.remove(); show(); }).ready.then(() => {
    move({ transform: ["none", `scale(${big})`], transformOrigin: [`${x}px ${y}px`, `${x}px ${y}px`] }, "old");
    // Першу половину дороги коло росте всередині кільця, а далі відкриває все.
    move({ clipPath: [0, box.width * 0.23 * (1 + big) / 2, far].map((r) => `circle(${r}px at ${x}px ${y}px)`) }, "new");
  }).catch(() => {});
}
