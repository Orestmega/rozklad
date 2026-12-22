// Шторка знизу: одна на весь застосунок. Вміст оновлюється на місці, закрити можна потягнувши вниз.
import { $, reduceMotion } from "./core.js";
import { patch } from "./lib/patch.js";

let view = null;   // функція, що повертає розмітку
let onClose = null;

const box = () => $("#sheet-root .sheet");

export function openSheet(render, closed = null) {
  const fresh = !box();
  view = render;
  onClose = closed;
  if (fresh) {
    $("#sheet-root").innerHTML = `<div class="backdrop" data-action="sheet-close"></div><div class="sheet" role="dialog" aria-modal="true"><div class="grab"></div><div class="sheet-body"></div></div>`;
    document.documentElement.classList.add("locked");
    drag(box());
  }
  updateSheet();
}

export function updateSheet() {
  if (view && box()) patch($(".sheet-body", box()), view());
}

export function closeSheet({ silent = false } = {}) {
  const root = $("#sheet-root");
  const done = onClose;
  view = onClose = null;
  document.documentElement.classList.remove("locked");
  if (!silent) done?.();
  if (!root.firstChild) return;
  if (reduceMotion.matches) { root.innerHTML = ""; return; }
  const gone = [...root.children];
  gone.forEach((e) => e.classList.add("out"));
  setTimeout(() => gone.forEach((e) => e.remove()), 220);
}

function drag(el) {
  let y0 = null, dy = 0, t0 = 0;
  el.addEventListener("pointerdown", (e) => {
    if (el.scrollTop > 0 || e.target.closest("button, input, select, a, .token")) return;
    y0 = e.clientY; dy = 0; t0 = e.timeStamp;
    el.style.transition = "none";
  });
  addEventListener("pointermove", (e) => {
    if (y0 == null || !el.isConnected) return;
    dy = Math.max(0, e.clientY - y0);
    if (dy > 4) el.setPointerCapture?.(e.pointerId);
    el.style.transform = `translateY(${dy}px)`;
  });
  const end = (e) => {
    if (y0 == null) return;
    const fast = dy / Math.max(1, e.timeStamp - t0) > 0.6;
    y0 = null;
    el.style.transition = "";
    if (dy > 110 || (fast && dy > 30)) { el.style.setProperty("--from", `${dy}px`); closeSheet(); }
    else el.style.transform = "";
  };
  addEventListener("pointerup", end);
  addEventListener("pointercancel", end);
}
