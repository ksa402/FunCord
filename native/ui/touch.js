// Holding a finger on something, or the right mouse button, opens its options.
export const held = { on: false }; // a hold just opened something: letting go is not a press
addEventListener("pointerdown", () => { held.on = false; }, true);
addEventListener("click", (e) => { if (held.on) { held.on = false; e.stopImmediatePropagation(); e.preventDefault(); } }, true);
/// `open` gets the place, and answers false when there is nothing to open there.
export function onHold(el, open) {
  let t = 0, x = 0, y = 0; const stop = () => clearTimeout(t);
  el.addEventListener("pointerdown", (e) => { stop(); if (e.pointerType === "mouse" || e.target.closest("input,textarea,.dots")) return; [x, y] = [e.clientX, e.clientY]; const at = e.target; t = setTimeout(() => { if (open(x, y, at) === false) return; held.on = true; navigator.vibrate?.(12); }, 450); });
  el.addEventListener("pointermove", (e) => { if (Math.hypot(e.clientX - x, e.clientY - y) > 10) stop(); }); for (const n of ["pointerup", "pointercancel", "pointerleave"]) el.addEventListener(n, stop);
  el.addEventListener("contextmenu", (e) => { if (e.pointerType && e.pointerType !== "mouse") return e.preventDefault(); if (e.defaultPrevented) return; if (open(e.clientX, e.clientY, e.target) !== false) { e.preventDefault(); e.stopPropagation(); } });
  return el;
}
