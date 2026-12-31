// Short sounds for what happens in a room. Each event has one file in sounds/; a missing file just means that event
// is silent. The files ship in the owner's and friends' builds, never in the public repo. All sounds are on by
// default; the user can turn them all off or on at once, or silence any one of them (Settings → Sounds).
import { t as T } from "./i18n.js";
import { icon } from "./icons.js";

// [event id, the file it plays]. Several events may share a file (the two mic clicks), so a file is decoded only once.
export const EVENTS = [
  ["join", "user_join"], ["leave", "user_leave"], ["out", "disconnect"], ["moved", "user_moved"],
  ["micOn", "unmute"], ["micOff", "mute"],
  ["theirMicOn", "unmute"], ["theirMicOff", "mute"],
  ["deafen", "deafen"], ["undeafen", "undeafen"],
  ["share", "stream_started"], ["unshare", "stream_ended"],
  ["watched", "stream_user_joined"], ["unwatched", "stream_user_left"],
  ["cam", "camera_on"], ["uncam", "camera_off"],
  ["message", "message1"], ["letter", "mention3"],
];

export function sounds({ $, stored }) {
  const make = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };
  const fileOf = Object.fromEntries(EVENTS);
  const off = () => new Set((stored("soundsOff") || "").split(",").filter(Boolean));
  const setOff = (s) => stored("soundsOff", [...s].join(","));

  // One sound context, made when first needed and closed once it has been quiet a while, so nothing runs for nothing.
  let ctx = null, shut = 0; const bufs = new Map(), when = new Map(), live = new Set();
  function audio() {
    clearTimeout(shut);
    if (!ctx) { try { ctx = new AudioContext(); } catch { return null; } const sp = stored("speaker"); if (sp) ctx.setSinkId?.(sp).catch(() => {}); }
    if (ctx.state !== "running") ctx.resume().catch(() => {});
    return ctx;
  }
  const rest = () => { clearTimeout(shut); shut = setTimeout(() => { if (!live.size) { ctx?.close().catch(() => {}); ctx = null; } }, 5000); };
  // Each file is fetched and decoded once, off the moment it is needed, and kept ready.
  function load(file) {
    if (!bufs.has(file)) bufs.set(file, fetch("sounds/" + file + ".mp3")
      .then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(r.status)))
      .then((b) => new OfflineAudioContext(1, 1, 48000).decodeAudioData(b))
      .catch(() => null));
    return bufs.get(file);
  }

  /// Plays an event's sound, unless it is switched off or the same one just played. `always` ignores the switch (to try it).
  async function play(id, { always = false } = {}) {
    const file = fileOf[id]; if (!file) return;
    const now = performance.now();
    if (!always) { if (off().has(id)) return; if (now - (when.get(id) || -1e5) < 120) return; }
    when.set(id, now);
    const buf = await load(file); if (!buf) return;
    const c = audio(); if (!c) return;
    try {
      const s = c.createBufferSource(), g = c.createGain();
      g.gain.value = 0.55; s.buffer = buf; s.connect(g).connect(c.destination);
      live.add(s); s.onended = () => { live.delete(s); g.disconnect(); rest(); }; s.start();
    } catch {}
  }
  const on = (id) => !off().has(id);               // whether this event's sound is turned on

  // ---- The settings list: all on / all off, and one switch (and a try button) per sound ----
  function draw() {
    const area = $("soundList"); if (!area) return; const gone = off();
    area.replaceChildren(...EVENTS.map(([id]) => {
      const try_ = make("button", { className: "bare try", type: "button", title: T("sndTry"), onclick: () => play(id, { always: true }) }, icon("sound"));
      try_.setAttribute("aria-label", T("sndTry") + ": " + T("snd_" + id));
      const box = make("input", { type: "checkbox", checked: !gone.has(id), onchange: () => { const s = off(); box.checked ? s.delete(id) : s.add(id); setOff(s); } });
      box.setAttribute("role", "switch"); box.setAttribute("aria-label", T("snd_" + id));
      return make("li", {}, try_, make("b", { className: "two", textContent: T("snd_" + id) }), make("span", { className: "switch" }, box));
    }));
  }
  const all = (gone) => () => { setOff(gone ? new Set(EVENTS.map((e) => e[0])) : new Set()); draw(); };
  if ($("soundsAll")) { $("soundsAll").onclick = all(false); $("soundsNone").onclick = all(true); }
  return { play, on, draw };
}
