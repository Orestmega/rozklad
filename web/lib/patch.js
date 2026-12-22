// Оновлення DOM на місці. Вузли, що не змінилися, лишаються тими самими, тож CSS-переходи справді видно:
// перемикач їде, сегмент ковзає, рядок розгортається.
//   data-key  — сталий вузол у списку (переживає вставки й перестановки);
//   data-keep — вузол живе сам, не чіпати (карта, жива лінія).
const keyOf = (n) => (n.nodeType === 1 ? n.getAttribute("data-key") : null);

function dropBlank(node) {
  for (const n of [...node.childNodes]) {
    if (n.nodeType === 3 && n.data.includes("\n") && !n.data.trim()) n.remove();
    else if (n.nodeType === 1) dropBlank(n);
  }
}

function syncAttrs(a, b) {
  for (const { name } of [...a.attributes]) if (!b.hasAttribute(name)) a.removeAttribute(name);
  for (const { name, value } of [...b.attributes]) if (a.getAttribute(name) !== value) a.setAttribute(name, value);
  // Властивість checked живе окремо від атрибута: після натискання вона вже інша.
  if (a.tagName === "INPUT" && a.type === "checkbox") a.checked = b.hasAttribute("checked");
}

function sync(a, b) {
  const wanted = new Set([...b.children].map(keyOf).filter((k) => k != null));
  const keyed = new Map();
  for (const n of [...a.children]) {
    const k = keyOf(n);
    if (k == null) continue;
    if (wanted.has(k)) keyed.set(k, n);
    else n.remove();
  }
  let cur = a.firstChild;
  let next = b.firstChild;
  while (next) {
    const after = next.nextSibling;
    const k = keyOf(next);
    let hit = null;
    if (k != null) {
      hit = keyed.get(k) ?? null;
      if (hit && hit.nodeName !== next.nodeName) { if (hit === cur) cur = cur.nextSibling; hit.remove(); hit = null; }
      keyed.delete(k);
    } else if (cur && cur.nodeName === next.nodeName && keyOf(cur) == null) hit = cur;

    if (!hit) a.insertBefore(next, cur);
    else {
      if (hit === cur) cur = cur.nextSibling;
      else a.insertBefore(hit, cur);
      if (hit.nodeType !== 1) { if (hit.data !== next.data) hit.data = next.data; }
      else if (!hit.hasAttribute("data-keep")) { syncAttrs(hit, next); sync(hit, next); }
    }
    next = after;
  }
  while (cur) { const n = cur.nextSibling; cur.remove(); cur = n; }
}

/** Приводить вміст target до html, змінюючи лише те, що справді змінилося. */
export function patch(target, html) {
  const t = document.createElement("template");
  t.innerHTML = html;
  dropBlank(t.content);
  sync(target, t.content);
}
