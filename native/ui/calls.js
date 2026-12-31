// One person calls another. A call is a small room of its own that nobody saves: its code goes sealed to the one who is
// called, and both enter it once they said yes. Until then everybody stays where they are.
import { t as T, called } from "./i18n.js";
import { icon } from "./icons.js";
import { avatar } from "./faces.js";
const RINGS = 35_000, ANSWER = 900;
export function calls({ invoke, $, toast, stored, settings, room, format }) {
  let out = null, inc = null, joined = null, bell = null; const text = (v, n) => String(v || "").slice(0, n);
  const make = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };
  const send = async (to, v) => { try { return (await (to.uid ? invoke("mate_ring", { uid: to.uid, v }) : invoke("member_ring", { code: to.code, pid: to.pid, v }))) || { ok: true }; } catch { return { ok: false, why: "silent" }; } };
  const same = (a, b) => !!a && !!b && (a.uid ? a.uid === b.uid : a.code === b.code && a.pid === b.pid);

  // ---- The sound: the ring plays from a file and loops; none at all while one talks to others, unless one wants it ----
  // The file ships in the owner's build, friends' APK and the owner's site, never in the public download; without it the
  // small tune below stands in, so the public program still rings.
  const ringBufs = new Map();
  function loadRing(file) {
    if (!ringBufs.has(file)) ringBufs.set(file, fetch("sounds/" + file + ".mp3").then((r) => (r.ok ? r.arrayBuffer() : Promise.reject())).then((b) => new OfflineAudioContext(1, 1, 48000).decodeAudioData(b)).catch(() => null));
    return ringBufs.get(file);
  }
  async function ring(on, own) {
    if (bell) { bell.stop(); bell = null; } invoke("call_light", { on: on && !own }); if (!on || (room.inside() && stored("ringBusy") !== "on")) return;
    const sound = new AudioContext(); if (stored("speaker")) sound.setSinkId?.(stored("speaker")).catch(() => {});
    if (sound.state !== "running") sound.resume().catch(() => {});
    const b = { sound, src: null, timer: 0, vib: 0, stopped: false, stop() { this.stopped = true; clearInterval(this.timer); clearInterval(this.vib); try { this.src?.stop(); } catch {} sound.close().catch(() => {}); } };
    bell = b;
    if (!own) { navigator.vibrate?.([300, 150, 300]); b.vib = setInterval(() => navigator.vibrate?.([300, 150, 300]), 2400); }
    const buf = await loadRing(own ? "outgoing-ring" : "incoming-ring");
    if (b.stopped || bell !== b) return;
    if (buf) { const s = sound.createBufferSource(), g = sound.createGain(); s.buffer = buf; s.loop = true; g.gain.value = own ? 0.5 : 0.85; s.connect(g).connect(sound.destination); s.start(); b.src = s; }
    else { // no file in this build: the little tune
      const note = (hz, at, len, loud) => { const o = sound.createOscillator(), g = sound.createGain(), t = sound.currentTime + at; o.type = "triangle"; o.frequency.value = hz; g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(loud, t + 0.02); g.gain.exponentialRampToValueAtTime(0.001, t + len); o.connect(g).connect(sound.destination); o.start(t); o.stop(t + len); };
      const play = () => { if (own) note(420, 0, 0.9, 0.05); else for (const [hz, at] of [[659, 0], [831, 0.16], [988, 0.32], [831, 0.62], [988, 0.78]]) note(hz, at, 0.5, 0.16); };
      play(); b.timer = setInterval(play, own ? 3200 : 2400);
    }
  }

  // ---- The card at the bottom ----
  function draw() {
    const c = inc || out, box = $("ring"); box.hidden = !c; home(); if (!c) return room.recut();
    const button = (pic, key, cls, fn) => { const b = make("button", { className: cls, title: T(key), onclick: fn }, icon(pic)); b.setAttribute("aria-label", T(key)); return b; };
    box.replaceChildren(avatar(c.name, c.face, c.faceCode), make("span", { className: "two" }, make("b", { textContent: called(c.name) }), make("small", { textContent: T(inc ? "callsYou" : out.acked ? "callRings" : "callGoes") })),
      ...(inc ? [button("call", "callYes", "yes", accept), button("callEnd", "callNo", "danger", refuse)] : [button("callEnd", "callStop", "danger", () => stop())]), ...(inc && room.inside() ? [make("p", { textContent: T("callLeaves") })] : [])); room.recut();
  }
  // A window over the page would lie over the card as well, so the card moves into it.
  const home = () => { const to = $("ring").hidden ? document.body : [...document.querySelectorAll("dialog[open]")].pop() || document.body; if ($("ring").parentElement !== to) to.append($("ring")); };
  new MutationObserver(home).observe(document.body, { subtree: true, attributes: true, attributeFilter: ["open"] });

  // ---- Calling ----
  async function start(p) {
    if (out || inc) return toast(T("callOne")); const to = p.uid ? { uid: p.uid } : { code: p.code, pid: p.pid }, id = crypto.randomUUID(), o = (out = { id, to, name: p.name, face: p.face, faceCode: p.uid ? null : p.code }); draw(); ring(true, true);
    o.code = await invoke("new_room_code"); const address = await invoke("invite", { code: o.code }), s = settings(); if (out !== o) return;
    o.t = setTimeout(() => stop("callSilent"), RINGS); const r = await send(to, { k: "call", id, room: address, name: s.name, face: s.faceKey }); if (out === o && !r.ok) end({ old: "callOld", away: "callAway", friend: "letterFriend" }[r.why] || "signSilent");
  }
  function end(why) { const o = out; out = null; clearTimeout(o?.t); ring(false); draw(); if (why) toast(T(why, called(o.name))); }
  function stop(why) { const o = out; if (!o) return; send(o.to, { k: "stop", id: o.id }); end(why); }
  // One of their devices will not take it; another one may still ring.
  function maybe(why) { const o = out; setTimeout(() => { if (out === o && !o.acked) end(why); }, ANSWER); }

  // ---- Being called ----
  function drop() { const i = inc; inc = null; clearTimeout(i?.t); ring(false); draw(); return i; }
  function refuse() { const i = drop(); if (i) send(i.from, { k: "no", id: i.id }); }
  async function accept() { const i = drop(); if (!i) return; joined = i.id; send(i.from, { k: "yes", id: i.id }); await room.call(i.room, called(i.name)); }

  function hear({ uid, code, pid, away, v }) {
    const from = uid ? { uid } : { code, pid }; if (away) { if (same(out?.to, from) && !out.acked) maybe("callAway"); return; }
    if (typeof v?.id !== "string" || v.id.length > 60) return; const mine = !!out && out.id === v.id && same(out.to, from), reply = (k) => send(from, { k, id: v.id });
    if (v.k === "call") {
      const to = format(text(v.room, 200)); if (!/^([0-9A-Z]{4}-){3}[0-9A-Z]{4}(@[\w.:/-]{1,130})?$/.test(to)) return; if (stored("noCalls")) return reply("off");
      const both = same(out?.to, from); if (both && v.id > out.id) return; // both pressed at once: the smaller of the two calls stands
      if ((out && !both) || (inc && !same(inc.from, from))) return reply("busy"); if (inc) drop(); if (both) end();
      const p = uid ? room.mate(uid) : room.member(code, pid); inc = { id: v.id, from, room: to, name: p?.name || text(v.name, 32), face: p?.face || (/^[0-9a-f]{32}$/.test(v.face) ? v.face : ""), faceCode: uid ? null : code };
      if (both) return accept(); inc.t = setTimeout(missed, RINGS + 5000); reply("rings"); draw(); ring(true);
    } else if (v.k === "stop") { if (inc?.id === v.id && same(inc.from, from)) missed(); else if (joined === v.id && room.inside()) room.endCall(); }
    else if (v.k === "taken") { if (inc?.id === v.id) drop(); } // on another device of one's own
    else if (v.k === "yes" && !mine) reply("stop");
    else if (!mine) return;
    else if (v.k === "rings") { out.acked = true; draw(); }
    else if (v.k === "off") maybe("callOff"); else if (v.k === "busy") maybe("callBusy");
    else if (v.k === "no") { reply("taken"); end("callRefused"); }
    else if (v.k === "yes") { const o = out; reply("taken"); joined = o.id; end(); room.call(o.code, called(o.name)); }
  }
  const missed = () => { const i = drop(); if (i) toast(T("callMissed", called(i.name))); };
  addEventListener("pagehide", () => stop());
  return { start, hear, reword: draw, busy: () => !!(out || inc) };
}
