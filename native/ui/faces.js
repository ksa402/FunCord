// The round pictures of people: their own picture, or the first letter of the name on a colour of their own.
import { called } from "./i18n.js";
const { invoke } = window.__TAURI__.core;
const COLOURS = ["#5b6bbf", "#b4567c", "#3f8f7d", "#b0693a", "#7d5bb5", "#3b84ad", "#8a7a35", "#a8505a"];
const known = new Map(), asked = new Set();
export const remember = (key, picture) => { if (key && picture) { known.set(key, picture); fill(key); } };
function fill(key) { for (const e of document.querySelectorAll(`[data-face="${key}"]`)) put(e, key); }
function put(e, key) { const p = known.get(key); if (!p) return; const i = new Image(); i.alt = ""; i.src = p; e.querySelector("img")?.remove(); e.append(i); }
// A friend's picture may still be on its way to the server when they are first seen.
async function ask(key, code) {
  if (asked.has(key)) return; asked.add(key);
  for (const pause of [0, 3000, 8000, 30000]) {
    await new Promise((r) => setTimeout(r, pause));
    const p = await invoke("face", { key, code }).catch(() => null); if (p) return remember(key, p);
  }
  asked.delete(key);
}
export function dress(e, name, key = "", code = "") {
  name = called(name); const now = name + "|" + key; if (e.dataset.now === now) return e; e.dataset.now = now;
  e.className = "av"; e.textContent = [...name][0].toUpperCase(); e.dataset.face = key;
  e.style.setProperty("--c", COLOURS[[...name].reduce((s, c) => (s * 31 + c.codePointAt(0)) >>> 0, 7) % COLOURS.length]);
  if (/^[0-9a-f]{32}$/.test(key)) { if (known.has(key)) put(e, key); else if (code || code === null) ask(key, code || ""); } // null: a friend, on the server where one signed in
  return e;
}
export const avatar = (name, key, code) => dress(document.createElement("span"), name, key, code);
// Any picture file becomes a small square that is quick to send.
export async function small(file) {
  const b = await createImageBitmap(file), side = Math.min(b.width, b.height), c = document.createElement("canvas"); c.width = c.height = 224;
  const g = c.getContext("2d"); g.imageSmoothingQuality = "high"; g.drawImage(b, (b.width - side) / 2, (b.height - side) / 2, side, side, 0, 0, 224, 224);
  for (const q of [0.88, 0.78, 0.65, 0.5, 0.3]) { const s = c.toDataURL("image/webp", q); if (s.length <= 24000) return s; }
  throw new Error("too large");
}
