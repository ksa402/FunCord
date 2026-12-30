// What `native/src` is for Windows, for a browser: the same commands, codes, encryption and messages, so people on
// the site and people with the program meet in the same rooms. The page itself (native/ui) is the very same one.
import { secure, vault, Signal } from "./talk.js";
import { Viewer, Host } from "./screen.js";

const VERSION = "0.0.0"; // set by scripts/site.mjs
const native = window.FunCordAndroid || null; // the Android app, around this page
let ear = () => {}; const early = [];
const ui = (e, v) => (ear ? ear({ payload: { e, v } }) : early.push([e, v]));

// ---- What this person has, on this device ----
const KEY = "engine", hex = secure.random, fresh = () => ({
  name: "", code: secure.newCode(), token: hex(32), device: hex(32), friends: [], quality: "1080p60", audio: true, noVoice: true, rooms: [], server: "", usual: "",
  lang: "", face: "", faceKey: "", hidden: [], account: secure.newKey(), session: "", handle: "", untold: false, synced: 0, mark: "", computer: hex(32),
});
let s; try { s = { ...fresh(), ...JSON.parse(localStorage.getItem(KEY)) }; } catch { s = fresh(); }
let changed = () => {}, look = false;
const save = () => localStorage.setItem(KEY, JSON.stringify(s));
const edit = (f) => { f(s); save(); changed(); };
const know = () => secure.usual(s.usual || s.server, !!s.usual);
const home = () => secure.server("@" + s.server);
const card = (code) => ({ name: s.name, handle: s.session ? s.handle : "", face: s.hidden.includes(code) ? "" : s.faceKey });
const short = (t) => [...String(t ?? "").replace(/\p{Cc}/gu, "").trim()].slice(0, 32).join("") || "بدون اسم";
const mark = () => secure.hash(JSON.stringify(vault.content(s)));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- Rooms: see native/src/party.rs ----
const open = async (room, x, context = "card") => (x ? room.unseal(context, x).catch(() => null) : null);
async function readable(room, list) {
  return Promise.all((Array.isArray(list) ? list : []).map(async (x) => { const v = (await open(room, x.d)) || {}; return { ...v, name: short(v.name), face: secure.isHex(v.face, 32) ? v.face : "", handle: /^[a-z0-9._]{3,20}$/.test(v.handle) ? v.handle : "", pid: x.pid, at: x.at }; }));
}
const named = async (room, d) => { const v = await open(room, d, "name"); return typeof v?.name === "string" ? short(v.name) : ""; };
const allNamed = (room, list) => Promise.all((Array.isArray(list) ? list : []).map(async (x) => ({ id: x.id, name: await named(room, x.d), since: x.since ?? null })));
async function places(room, list) { const l = await allNamed(room, list); return l.length ? l : [{ id: "main", name: "" }]; }
const chatContext = (at, pid) => `chat>${at}>${pid}`;
async function message(room, at, m) { const v = await open(room, m.d, chatContext(at, m.pid)); return typeof v?.text === "string" ? { n: m.n, pid: m.pid, name: short(v.name), face: secure.isHex(v.face, 32) ? v.face : "", text: v.text.slice(0, 4000) } : null; }

let inside = null; // the room one is in
async function enter({ code, at }) {
  if (!secure.isCode(code)) throw "code";
  code = secure.format(code); leave(); watches.get(code)?.stop(); watches.delete(code);
  const room = await secure.party(code), id = hex(16), base = `${secure.server(code)}/party/${room.id}/${id}`, to = (at) => (/^[0-9a-zA-Z-]{1,36}$/.test(at || "") ? `${base}?at=${at}` : base);
  const share = await secure.shareCode(s.device, room), me = inside = { code, room, id, share, shown: card(code), tiles: new Map() };
  me.signal = new Signal(() => to(at), await secure.passport(s.device, s.computer, room), async (m) => {
    if (inside !== me) return;
    if (m.t === "fatal") return ui("room", m);
    if (m.t === "sig") { const v = await room.unseal(`party>${m.from}>${id}`, m.d).catch(() => null); return v && ui("room", { t: "say", from: m.from, v }); }
    if (m.t === "welcome") { me.signal.send({ t: "card", d: await room.seal("card", me.shown) }); if (m.at) at = m.at; }
    if (m.t === "welcome" || m.t === "roles") { m.rooms = await places(room, m.rooms); for (const k of ["admins", "bans", "mutes"]) m[k] = await readable(room, m[k]); m.name = await named(room, m.name); }
    ui("room", m);
  });
  awake(true); native?.inRoom?.(true); watchRooms();
  return { id, share: share.code, code };
}
function leave() {
  host?.stop(); host = null; if (!inside) return; const old = inside; inside = null;
  for (const t of old.tiles.values()) t.close(); old.signal.stop(); awake(false); native?.inRoom?.(false); changed();
}
const party = (make) => { const r = inside; if (!r) return; const m = make(r.room, r); return (r.said = (r.said || Promise.resolve()).then(async () => r.signal.send(await m))); }; // in the order it was said

const watches = new Map(); // code -> the look at a saved server from outside
async function watch(code) {
  const w = { stop() { w.over = true; w.signal?.stop(); clearTimeout(w.again); } }; watches.set(code, w);
  const room = await secure.party(code), pass = await secure.passport(s.device, s.computer, room); if (w.over) return;
  const tell = async () => w.signal.send({ t: "card", d: await room.seal("card", card(code)) }); w.tell = tell;
  w.arrange = async ({ name, ...m }) => w.signal.send(name === undefined ? m : { ...m, d: await room.seal("name", { name }) });
  let me = null; w.write = async ({ at, key, text }) => { if (me) w.signal.send({ t: "chat-send", at, k: key, d: await room.seal(chatContext(at, me), { ...card(code), text: [...text].slice(0, 2000).join("") }) }); };
  w.ring = async ({ pid, v }) => { if (me) w.signal.send({ t: "ring", pid, d: await room.seal(`ring>${me}>${pid}`, v) }); };
  const start = () => {
    me = null; w.signal = new Signal(() => `${secure.server(code)}/peek/${room.id}/${hex(16)}`, pass, async (m) => {
      if (w.over) return;
      if (m.t === "fatal") w.again = setTimeout(start, 300_000); // perhaps the ban is lifted by then
      else if (m.t === "hello") { me = m.you; ui("presence", { code, role: m.role }); await tell(); }
      else if (m.t === "removed") ui("presence", { code, banned: true });
      else if (m.t === "members") ui("presence", { code, members: await readable(room, m.list) });
      else if (m.t === "member") ui("presence", { code, member: (await readable(room, [m]))[0] });
      else if (m.t === "member-gone") ui("presence", { code, gone: m.pid });
      else if (m.t === "ring") { const v = m.away ? null : await open(room, m.d, `ring>${m.from}>${me}`); if (v || m.away) ui("ring", { code, pid: m.from, ...(m.away ? { away: true } : { v }) }); }
      else if (m.t === "inside") {
        const people = await readable(room, m.people), seen = new Set([me, ...people.map((p) => p.pid)]), online = (await readable(room, m.online)).filter((p) => !seen.has(p.pid) && seen.add(p.pid));
        ui("presence", { code, name: await named(room, m.name), icon: await named(room, m.icon), rooms: await places(room, m.rooms), chats: await allNamed(room, m.chats), last: m.last, now: m.now, you: me, people, online });
      } else if (m.t === "chat") { const v = await message(room, m.at, m); if (v) ui("chat", { code, t: m.t, at: m.at, k: m.k, m: v }); }
      else if (m.t === "chat-log") ui("chat", { code, t: m.t, at: m.at, before: m.before, more: m.more, first: m.list[0]?.n, list: (await Promise.all(m.list.map((x) => message(room, m.at, x)))).filter(Boolean) });
      else if (m.t === "chat-gone" || m.t === "chat-no") ui("chat", { code, ...m });
    });
  };
  start();
}
function watchRooms() {
  for (const [code, w] of watches) if (!s.rooms.some((r) => r.code === code)) { w.stop(); watches.delete(code); }
  for (const { code } of s.rooms.slice(0, 40)) if (!watches.has(code)) watch(code);
}
const lookAgain = () => { for (const w of watches.values()) w.stop(); watches.clear(); watchRooms(); };

// ---- The account, kept sealed on the server: see native/src/vault.rs and main.rs ----
const published = new Set();
async function publish() {
  if (!s.face) return; const to = new Set(s.rooms.filter((r) => !s.hidden.includes(r.code)).map((r) => secure.server(r.code))); if (s.session) to.add(home());
  for (const server of to) { const k = server + s.faceKey; if (!server || published.has(k)) continue; published.add(k); if (!(await vault.putFace(server, s.faceKey, s.face))) published.delete(k); }
}
const accountAt = (key = s.account) => secure.server(secure.on(key, s.server));
async function keepAccount() {
  for (let first = true; ; first = false) {
    if (!first) { await new Promise((r) => (changed = r)); changed = () => { again = true; }; await wait(2000); }
    do {
      again = false; const now = await mark(), news = now !== s.mark, peek = look && !inside, who = s.account;
      if (!s.name || (!first && !news && !peek)) break;
      look = false; const a = news ? await vault.put(accountAt(), s) : await vault.get(accountAt(), who);
      if (who !== s.account) { again = true; continue; }
      if (a.saved) { s.synced = a.saved; s.mark = now; save(); tell({ t: "kept" }); }
      else if (a.empty) { s.synced = 0; s.mark = ""; save(); again = true; }
      else if (a.newer && a.at > s.synced) {
        if (inside) { look = true; break; } // who one is must not change inside a room
        if (!vault.adopt(s, a.newer, news)) break;
        s.synced = a.at; if (!news) s.mark = await mark(); save(); lookAgain(); publish(); ui("account", null); again = news;
      } else if (a.failed && news) setTimeout(() => changed(), 60_000);
    } while (again);
  }
}
let again = false;

// ---- Google, the username and friends: see native/src/people.rs ----
let people = null; const known = { handle: "", uid: null, quiet: false, turn: 0, list: [], connected: false }, waiting = new Map(); let asked = 0;
const person = (v) => { const t = (k, n) => String(v?.[k] ?? "").replace(/\p{Cc}/gu, "").slice(0, n), uid = t("uid", 32); return secure.isHex(uid, 32) ? { uid, handle: t("handle", 20), name: t("name", 32), face: secure.isHex(v.face, 32) ? v.face : "", state: t("state", 6), online: v.online === true, pub: t("pub", 64), last: Number(v.last) || 0 } : null; };
function ask(m, via = people) {
  if (!via) return Promise.reject("out"); const n = ++asked;
  return new Promise((ok, no) => { waiting.set(n, ok); via.send({ ...m, n }); setTimeout(() => { if (waiting.delete(n)) no("silent"); }, 8000); });
}
const tell = (m) => { if (people) ask(m).catch(() => {}); };
const tellMe = () => { if (s.session && s.name) tell({ t: "me", name: s.name, face: s.faceKey }); };
// Letters between two friends, and ringing: sealed for the two of them, for their kind and direction.
const sealWith = async (uid) => { const f = known.list.find((f) => f.uid === uid && f.state === "friend"); return f?.pub ? secure.pair(s.account, f.pub) : null; };
const forMate = async (kind, to, v) => (await sealWith(to))?.seal(`${kind}>${known.uid}>${to}`, v) ?? null;
async function fromMate(kind, by, from, d) { if (![by, known.uid].includes(from)) return null; const r = await sealWith(by); return r ? r.unseal(`${kind}>${from}>${from === known.uid ? by : known.uid}`, d).catch(() => null) : null; }
async function letter(by, { uid, n, d }) { const v = await fromMate("letter", by, uid, d); return typeof v?.text === "string" ? { n, pid: uid, name: short(v.name), face: secure.isHex(v.face, 32) ? v.face : "", text: v.text.slice(0, 4000) } : null; }
async function mateNews(m) {
  if (m.t === "letter") { const v = await letter(m.with, { uid: m.from, n: m.at, d: m.d }); if (v) ui("chat", { code: "@" + m.with, at: "dm", t: "chat", k: m.k, m: v }); }
  else if (m.t === "letter-gone") ui("chat", { code: "@" + m.with, at: "dm", t: "chat-gone", n: m.at });
  else { const v = await fromMate("ring", m.from, m.from, m.d); if (v) ui("ring", { uid: m.from, v }); }
}
function meet() {
  people?.stop(); people = null; Object.assign(known, { handle: "", uid: null, quiet: false, list: [], connected: false }); if (!s.session) return;
  const mine = people = new Signal(() => home() + "/people", ["shoof1", s.session], async (m) => {
    if (people !== mine) return; if (["letter", "letter-gone", "ring"].includes(m.t)) return mateNews(m);
    if (m.t === "fatal") { edit((s) => { s.session = ""; }); people = null; return ui("signed-out", null); }
    if (m.t === "re") { waiting.get(m.n)?.(m); return waiting.delete(m.n); }
    if (m.t === "hello") { known.connected = true; known.turn++; known.list = (m.friends || []).map(person).filter(Boolean); }
    if (m.t === "person") { const p = person(m.person); if (!p) return; const i = known.list.findIndex((f) => f.uid === p.uid); if (i < 0) known.list.push(p); else known.list[i] = p; }
    if (m.t === "gone") known.list = known.list.filter((f) => f.uid !== m.uid);
    if (m.t === "hello" || m.t === "me") {
      known.handle = s.handle = m.you?.handle || ""; known.uid = m.you?.uid || null; known.quiet = m.you?.quiet === true; const same = m.you?.name === s.name && m.you?.face === s.faceKey, mine = s.name && s.untold; if (same) s.untold = false; save();
      if (m.t === "hello") secure.pairPublic(s.account).then((pub) => { if (pub !== m.you?.pub) tell({ t: "me", pub }); });
      if (m.t === "hello" && !same && mine) tellMe();
      if (m.t === "hello" || !same) { look = true; changed(); } ui("account", null);
    }
    if (m.t === "kept") { look = true; changed(); }
    ui("people", structuredClone(known));
  });
}
// One goes to Google and comes back to this page with a ticket, which only this browser can use.
async function googleIn() {
  if (inside) throw "room"; const { google, web } = await guest(); if (!google) throw google === false ? "off" : "silent"; if (!web) throw "off";
  const verifier = hex(32), state = hex(16); localStorage.setItem("signing", JSON.stringify({ verifier, state, until: Date.now() + 600_000 }));
  const q = new URLSearchParams({ web: native ? "app" : location.origin + location.pathname, challenge: await secure.hash(verifier, 64), state, lang: s.lang === "en" ? "en" : "ar" });
  const to = `${home().replace(/^ws/, "http")}/sign-in?${q}`; if (native?.browse) { native.browse(to); return new Promise((ok, no) => { cameBack = [ok, no]; }); }
  location.href = to; return new Promise(() => {});
}
let cameBack = null; const stopSigning = () => { cameBack?.[1]("stopped"); cameBack = null; };
const guest = () => vault.once(home() + "/people", null).then((m) => (m?.t === "open" ? { google: !!m.google, web: native ? "web" in m : !!m.web } : {}));
async function finish(ticket, state) {
  let flow; try { flow = JSON.parse(localStorage.getItem("signing")); } catch {} localStorage.removeItem("signing");
  if (!flow || flow.state !== state || flow.until < Date.now()) throw "no";
  const got = await vault.once(home() + "/people", { t: "ticket", ticket, verifier: flow.verifier }, (m) => m.t !== "open"); if (got?.t !== "session") throw "no";
  // The person's own things come here, or this device's go to a person who is new.
  const line = await new Promise((ok, no) => { const l = new Signal(() => home() + "/people", ["shoof1", got.token], (m) => { if (m.t === "hello") ok(l); else if (m.t === "re") { waiting.get(m.n)?.(m); waiting.delete(m.n); } else if (m.t === "fatal") no("no"); }); setTimeout(() => { l.stop; no("silent"); }, 9000); });
  const { key } = await ask({ t: "vault", key: secure.format(s.account) }, line).finally(() => line.stop()); if (!secure.isKey(key)) throw "no";
  const n = structuredClone(s);
  if (key !== secure.format(s.account)) {
    let a; for (let i = 0; i < 3; i++) { a = await vault.get(accountAt(key), key); if (!a.failed) break; } if (a.failed) throw "silent";
    n.account = key; n.synced = 0; n.mark = "";
    if (a.newer) { const who = structuredClone(n); if (!vault.adopt(who, a.newer, false) || !vault.adopt(n, a.newer, true)) throw "no"; Object.assign(n, { name: who.name, face: who.face, faceKey: who.faceKey, synced: a.at }); }
  }
  if (!n.name) { n.name = short(got.you.name); if (!n.face && vault.isFace(got.picture)) { n.face = got.picture; n.faceKey = hex(16); } }
  Object.assign(n, { session: got.token, handle: got.you.handle || "", untold: true }); Object.assign(s, n); save(); changed();
}
async function googleOut() {
  if (inside) throw "room";
  for (let turn = 0; (await mark()) !== s.mark; turn++) {
    const a = await vault.put(accountAt(), s); if (a.saved) break;
    if (turn < 3 && a.newer && vault.adopt(s, a.newer, true)) { s.synced = a.at; save(); } else if (turn < 3 && a.empty) s.synced = 0; else throw "silent";
  }
  await ask({ t: "out" }).catch(() => {}); people?.stop(); people = null;
  const { lang, quality, audio, noVoice, server, usual, computer } = s; for (const k of Object.keys(s)) delete s[k]; Object.assign(s, fresh(), { lang, quality, audio, noVoice, server, usual, computer }); save(); lookAgain();
}

// ---- Pictures: between the page and the buttons that lie over them ----
// The program draws above its page and is told what to leave free. Here the pictures lie beneath the buttons by themselves.
const layer = document.createElement("div"); layer.id = "screens";
function show(places, quiet) {
  const d = devicePixelRatio, { left, top } = layer.getBoundingClientRect(); layer.classList.toggle("quiet", !!quiet);
  for (const [id, t] of inside?.tiles || []) { const p = places.find((p) => p[0] === id)?.[1].map((v) => v / d); t.place(p && [p[0] - left, p[1] - top, ...p.slice(2)]); }
}
class Tile {
  constructor(id) {
    this.id = id; const v = this.video = document.createElement("video"); v.playsInline = v.muted = v.autoplay = true; v.hidden = true; v.disablePictureInPicture = true; (id ? layer : document.getElementById("watch")).append(v);
    v.onresize = () => v.videoWidth && ui("video-shape", [id, v.videoWidth, v.videoHeight]);
    // A finger has no hover: the first touch shows the picture's buttons, the next one enlarges it, holding opens the options.
    let last = 0, held, tap = 0; const at = (e) => { const r = layer.getBoundingClientRect(), b = this.box || [0, 0]; return [(e.clientX - r.left - b[0]) * devicePixelRatio, (e.clientY - r.top - b[1]) * devicePixelRatio]; }, menu = (e) => { ui("video-menu", [id, ...at(e)]); };
    v.onpointermove = (e) => { if (e.pointerType !== "touch" && (e.movementX || e.movementY)) ui("video-mouse", [id, ...at(e)]); if (e.pointerType === "touch" && Math.hypot(e.movementX, e.movementY) > 6) clearTimeout(held); };
    v.onpointerdown = (e) => { if (e.pointerType === "touch") held = setTimeout(() => { held = 0; menu(e); }, 500); };
    v.addEventListener("touchend", (e) => e.preventDefault()); // else the browser adds a mouse press, which would close what was just opened
    v.onpointercancel = () => clearTimeout(held);
    v.onpointerup = (e) => {
      if (e.pointerType !== "touch") return; if (!held) return; clearTimeout(held); if (!document.getElementById("menu").hidden) return ui("video-click", id); const now = Date.now(); ui("video-mouse", [id]);
      if (now - tap < 300) { tap = 0; clearTimeout(this.single); return ui("video-dblclick", id); }
      const awake = now - last < 3000; last = tap = now; if (awake || document.body.classList.contains("solo")) this.single = setTimeout(() => ui("video-click", id), 300);
    };
    v.onclick = (e) => { if (e.pointerType !== "touch") ui("video-click", id); }; v.ondblclick = () => { if (Date.now() - last > 1000) ui("video-dblclick", id); };
    v.oncontextmenu = (e) => { e.preventDefault(); if (e.pointerType !== "touch") menu(e); };
  }
  place(p) {
    const v = this.video; v.hidden = !p; if (!p) return; this.box = p; const { z, x, y } = this.part || { z: 1, x: 0, y: 0 };
    // Closer: the picture grows, and only the part inside its box is left of it.
    Object.assign(v.style, { left: p[0] + "px", top: p[1] + "px", width: p[2] + "px", height: p[3] + "px", borderRadius: z > 1 ? 0 : p[4] + "px", transformOrigin: "0 0", transform: z > 1 ? `scale(${z}) translate(${-x * 100}%,${-y * 100}%)` : "", clipPath: z > 1 ? `inset(${y * 100}% ${(1 - x - 1 / z) * 100}% ${(1 - y - 1 / z) * 100}% ${x * 100}% round ${p[4] / z}px)` : "" });
  }
  zoom(part) { this.part = part; if (this.box && !this.video.hidden) this.place(this.box); }
  show(stream) { if (this.video.srcObject !== stream) { this.video.srcObject = stream; if (stream) this.video.play().catch(() => {}); } }
  close() { this.viewer?.stop(); this.video.srcObject = null; this.video.remove(); }
}
let speaker = ""; const viewers = () => [...(inside?.tiles.values() || []), direct].map((t) => t?.viewer).filter(Boolean);

let host = null, direct = null;
async function hostStart({ quality, audio, noVoice, room, second }) {
  const size = { native120: [3840, 2160, 120], "1440p60": [2560, 1440, 60], "1080p60": [1920, 1080, 60] }[quality] || [3840, 2160, 60];
  const source = await (native?.share ? native.share(...size, audio) : Host.ask(size, audio)); // first of all: a browser allows this only right after a press
  host?.stop(); host = null; edit((s) => Object.assign(s, { quality, audio, noVoice }));
  let { code, token } = s, server = secure.server(secure.on(s.code, s.server)); if (room) { if (!inside) { source.stop(); throw "no room"; } ({ code, token } = second ? await secure.shareCode(s.device + second, inside.room) : inside.share); server = secure.server(inside.code); }
  const mine = host = new Host({ server, code, token, name: s.name || "صاحبك", size, source, ui: (e, v) => host === mine && ui(e, v) }); await mine.start(); return code;
}

// ---- The page asks ----
const clip = async (text) => { try { if (text === null || text === undefined) return await navigator.clipboard.readText(); await navigator.clipboard.writeText(text); } catch { if (text) { const t = document.createElement("textarea"); t.value = text; (document.querySelector("dialog[open]") || document.body).append(t); t.select(); document.execCommand("copy"); t.remove(); } } return ""; };
let lock = null; async function awake(on) { if (!on) { lock?.release().catch(() => {}); lock = null; } else if (!document.hidden) lock = await navigator.wakeLock?.request("screen").catch(() => null); }
document.addEventListener("visibilitychange", () => { if (!document.hidden && (inside || direct)) awake(true); });
let full = false; document.addEventListener("fullscreenchange", () => { if (!document.fullscreenElement && full) { full = false; const e = new KeyboardEvent("keydown", { key: "Escape" }); dispatchEvent(e); } });
const tileOf = (id) => inside?.tiles.get(id);
const commands = {
  state: () => structuredClone({ name: s.name, code: secure.on(s.code, s.server), server: s.server, homeless: !s.server && !s.usual, version: VERSION, usual: s.usual, friends: s.friends, quality: s.quality, audio: s.audio, noVoice: s.noVoice, rooms: s.rooms, face: s.face, faceKey: s.faceKey, hidden: s.hidden, signed: !!s.session, handle: s.handle }),
  set_profile({ name, face }) {
    name = [...name.replace(/\p{Cc}/gu, "").trim()].slice(0, 32).join(""); if (!name || (face && !vault.isFace(face))) throw "bad";
    edit((s) => { s.name = name; if (typeof face === "string" && face !== s.face) { s.faceKey = face ? hex(16) : ""; s.face = face; } s.untold = !!s.session; }); tellMe(); for (const w of watches.values()) w.tell?.(); publish();
  },
  room_face({ code, show }) { edit((s) => { s.hidden = s.hidden.filter((h) => h !== code); if (!show) s.hidden.push(code); }); for (const w of watches.values()) w.tell?.(); publish(); },
  face: ({ key, code }) => (secure.isHex(key, 32) ? vault.getFace(code ? secure.server(code) : home(), key) : null),
  google_ready: async () => { if (!home()) return null; const g = await guest(); return g.google === undefined ? null : g.google && g.web; },
  google_in: googleIn, google_stop: stopSigning, google_out: googleOut,
  async people_ask({ what, value }) {
    const m = { handle: { t: "me", handle: value }, free: { t: "free", handle: value }, ask: { t: "ask", handle: value }, accept: { t: "accept", uid: value }, drop: { t: "drop", uid: value } }[what]; if (!m) throw "bad";
    const a = await ask(m); if (what === "handle" && a.ok) edit((s) => { s.handle = value; }); return a;
  },
  people_now: () => structuredClone(known),
  async mate_write({ uid, key, text }) { const d = await forMate("letter", uid, { name: s.name, face: s.faceKey, text: [...text].slice(0, 2000).join("") }); return d ? ask({ t: "letter", uid, k: key, d }) : { ok: false, why: "old" }; },
  async mate_letters({ uid, before }) { const a = await ask({ t: "letter-get", uid, before }); if (a.ok) ui("chat", { code: "@" + uid, at: "dm", t: "chat-log", before: before ?? null, more: a.more, first: a.list[0]?.n, list: (await Promise.all(a.list.map((x) => letter(uid, x)))).filter(Boolean) }); },
  mate_drop: ({ uid, n }) => ask({ t: "letter-drop", uid, at: n }), mate_quiet: ({ on }) => ask({ t: "me", quiet: on }),
  async mate_ring({ uid, v }) { const d = await forMate("ring", uid, v); return d ? ask({ t: "ring", uid, d }) : { ok: false, why: "old" }; },
  member_ring: ({ code, ...m }) => watches.get(code)?.ring?.(m), call_light() {},
  account_key: () => secure.invite(secure.on(s.account, s.server)), invite: ({ code }) => secure.invite(code),
  open_guide: () => { const at = "https://github.com/ksa402/FunCord/blob/main/docs/" + (s.lang === "en" ? "self-hosting.md" : "self-hosting.ar.md"); if (native) native.browse(at); else window.open(at, "_blank", "noopener"); },
  async account_use({ key }) {
    if (!secure.isKey(key)) throw "key"; key = secure.format(key); const a = await vault.get(secure.server(key), key); if (a.empty) throw "unknown"; if (!a.newer) throw "silent"; if (inside) throw "room";
    const n = structuredClone(s); if (!vault.adopt(n, a.newer, false)) throw "unknown"; const [k, at] = key.split("@"); n.account = secure.format(k); if (at) n.server = at; else if (n.usual) n.server = "";
    n.synced = a.at; Object.assign(s, n); s.mark = await mark(); save(); know(); lookAgain(); publish();
  },
  set_lang: ({ lang }) => edit((s) => { s.lang = lang; }), set_theme: ({ theme }) => localStorage.setItem("look", theme),
  async set_server({ address }) {
    let at = ""; if (address.trim()) { at = secure.hostOf(address); if (!at) throw "address"; const m = await vault.once(`${secure.server("@" + at)}/room/${hex(32)}/viewer`, null); if (m?.t !== "welcome") throw "silent"; }
    if (at === s.usual) at = ""; edit((s) => { if (s.server !== at) { s.session = ""; s.handle = ""; s.synced = 0; s.mark = ""; } s.server = at; }); know(); meet();
  },
  window_do: () => false, new_code: () => edit((s) => { s.code = secure.newCode(); s.token = hex(32); }),
  forget_friend: ({ code }) => edit((s) => { s.friends = s.friends.filter((f) => f.code !== code); }), remember_friend: ({ code, name }) => edit((s) => { s.friends = [{ code, name: short(name) }, ...s.friends.filter((f) => f.code !== code)].slice(0, 60); }),
  source_picture: () => "",
  list_sources: () => [{ id: "ask", screen: false, primary: true, name: s.lang === "en" ? (native ? "This phone's screen" : "Screen, window or tab") : native ? "شاشة الجوال" : "شاشة أو نافذة أو تبويب", detail: "", image: "" }],
  host_start: hostStart, host_stop() { host?.stop(); host = null; }, host_status: () => host?.status() || null, host_kick: ({ id }) => host?.kick(id),
  async view_start({ code, fast }) {
    if (!secure.isCode(code)) throw "code"; code = secure.format(code); if (code === secure.on(s.code, s.server)) throw "own"; commands.view_stop();
    direct = new Tile(0); direct.viewer = new Viewer({ server: secure.server(code), code, name: s.name || "صاحبك", device: s.device, computer: s.computer, volume: 100, fast, speaker, ui, show: (x) => direct?.show(x) }); awake(true);
  },
  view_stop() { direct?.close(); direct = null; if (!inside) awake(false); }, view_mode: ({ fast }) => direct?.viewer.mode(fast), view_status: () => direct?.viewer.status() || null, set_volume: ({ value }) => direct?.viewer.volume(value),
  video_layout({ visible, bar }) { const r = document.getElementById("watch").getBoundingClientRect(); direct?.place(visible ? [0, 0, r.width, r.height - bar / devicePixelRatio, 0] : null); },
  line_ping: () => inside?.signal.ping() ?? null, new_room_code: () => secure.on(secure.newCode(), s.server),
  room_enter: enter, room_leave: leave,
  room_say: ({ to, value }) => party(async (r, me) => ({ to, d: await r.seal(`party>${me.id}>${to}`, value) })),
  async room_card({ sharing, kind, dev }) { const r = inside; if (!r) return null; const c = { ...card(r.code), sharing, kind, dev }; if (JSON.stringify(c) !== JSON.stringify(r.shown)) { r.shown = c; r.signal.send({ t: "card", d: await r.room.seal("card", c) }); } return c; },
  room_remove: ({ id, ban, name }) => party(async (r) => ({ t: "kick", id, ban, d: await r.seal("card", { name }) })),
  room_go: ({ at }) => party(() => ({ t: "go", at })), room_arrange: ({ code, what }) => watches.get(code)?.arrange?.(what), chat_send: ({ code, ...m }) => watches.get(code)?.write?.(m),
  open_link({ url }) { if (!/^https?:\/\/[^\s"]{1,2000}$/.test(url)) return; if (native) native.browse(url); else window.open(url, "_blank", "noopener,noreferrer"); },
  async server_face({ code, face }) { const key = hex(16); if (!vault.isFace(face)) throw "bad"; if (!(await vault.putFace(secure.server(code), key, face))) throw "silent"; return key; },
  room_unban: ({ pid }) => party(() => ({ t: "unban", pid })),
  room_mute: ({ id, pid, on, name }) => party(async (r) => ({ t: "mute", id, pid, on, d: await r.seal("card", { name }) })),
  room_name: ({ name }) => party(async (r) => ({ t: "name", d: await r.seal("name", { name }) })),
  room_admin: ({ id, pid, on, name }) => party(async (r) => ({ t: "admin", id, pid, on, d: await r.seal("card", { name }) })),
  camera_took() {}, watch_rooms() { watchRooms(); publish(); },
  room_rename: ({ code, name }) => edit((s) => { for (const r of s.rooms) if (r.code === code) r.name = name.trim().slice(0, 32); }),
  room_save({ code, name }) { code = secure.format(code); edit((s) => { s.rooms = [{ code, name: name.trim().slice(0, 32) }, ...s.rooms.filter((r) => !secure.same(r.code, code))]; }); watchRooms(); publish(); },
  room_forget({ code }) { const w = [...watches].find(([c]) => secure.same(c, code)); if (w) { watches.delete(w[0]); w[1].arrange?.({ t: "member-drop" }); setTimeout(w[1].stop, 1500); } edit((s) => { s.rooms = s.rooms.filter((r) => !secure.same(r.code, code)); }); watchRooms(); },
  own_tile({ id }) { if (!host || !inside) throw "not sharing"; if (!host.stream) throw "no view"; const t = new Tile(id); t.show(host.stream); inside.tiles.set(id, t); },
  tile_open({ id, code, volume, fast }) {
    if (!secure.isCode(code)) throw "code"; if (!inside) throw "no room"; const t = new Tile(id); inside.tiles.set(id, t);
    // Members share on the server where the room itself meets, whatever their message says.
    t.viewer = new Viewer({ server: secure.server(inside.code), code, name: s.name || "صاحبك", device: s.device, computer: s.computer, volume, fast, speaker, ui: (e, v) => ui("tile", { id, e, v }), show: (x) => t.show(x) });
  },
  tile_close({ id }) { tileOf(id)?.close(); inside?.tiles.delete(id); }, tile_zoom: ({ id, ...part }) => tileOf(id)?.zoom(part), tile_volume: ({ id, value }) => tileOf(id)?.viewer?.volume(value), tile_mode: ({ id, fast }) => tileOf(id)?.viewer?.mode(fast),
  tile_layout: ({ places, quiet }) => show(places, quiet), tile_status: () => Object.fromEntries([...(inside?.tiles || [])].filter(([, t]) => t.viewer).map(([id, t]) => [id, t.viewer.status()])),
  bridge_open: async () => { throw "a browser has no way round"; },
  async set_speaker({ name }) { const d = name && (await navigator.mediaDevices.enumerateDevices()).find((d) => d.kind === "audiooutput" && d.label === name); speaker = d ? d.deviceId : ""; for (const v of viewers()) v.speaker(speaker); },
  report: () => `FunCord web ${VERSION}\n${navigator.userAgent}\n${innerWidth}x${innerHeight}`,
  async fullscreen({ on }) {
    on ??= !full; full = on; if (native) { await native.fullscreen(on); return on; } const e = document.documentElement; // an iPhone has no such thing: there the page itself is as large as it gets
    try { if (on) await (e.requestFullscreen?.() ?? null); else if (document.fullscreenElement) await document.exitFullscreen(); } catch {} return on;
  },
  clipboard: ({ text }) => clip(text), came_back: () => ({ died: false }), update_news: news, update_now: () => renew(newest), update_later() { localStorage.laterThan = newest; native?.updateStop(); },
  battery: () => native?.battery(), battery_ask: () => native?.battery("-ask"), battery_maker: () => native?.battery("-maker"),
};

// ---- The Android app renews itself; whoever says "later" to a version is not asked about it again, and keeps the button ----
let newest = "", looked = 0;
async function news() {
  if (!native) return null; looked = Date.now(); const version = await native.update().catch(() => null); if (!version) return null; newest = version;
  if (!inside && localStorage.laterThan !== version) setTimeout(() => renew(version).catch(() => {}), 800); return { state: "ready", version };
}
async function renew(version) {
  if (inside) throw "room"; const say = (state, part = 0) => ui("update", { state, version, part }); window.FunCordUpdate = (part) => say(part > 100 ? "installing" : "getting", Math.min(part, 100)); say("getting");
  try { await native.updateGet(); } catch (why) { if (why === "busy") return; localStorage.laterThan = version; say("ready"); if (why !== "no") throw why; }
}
if (native) document.addEventListener("visibilitychange", async () => { if (!document.hidden && !inside && Date.now() - looked > 6 * 3600_000) { const v = await news(); if (v) ui("update", v); } });

// ---- Beginning ----
async function begin() {
  document.getElementById("room").append(layer); document.body.classList.add(native ? "app" : "web"); document.body.classList.toggle("noShare", !native?.share && !navigator.mediaDevices?.getDisplayMedia);
  // The server this page came from is the one it speaks to, unless the page says another.
  if (!s.usual) { const at = window.FUNCORD_SERVER ?? (await fetch("server.txt").then((r) => (r.ok ? r.text() : "")).catch(() => "")).trim(); s.usual = at === "same" ? location.host : secure.hostOf(at) || ""; save(); }
  know(); vault.tidy(s); save(); const q = new URLSearchParams(location.hash.slice(1)), code = decodeURIComponent(location.hash.slice(1));
  if (location.hash) history.replaceState(null, "", location.pathname);
  if (q.get("ticket")) await finish(q.get("ticket"), q.get("state")).catch((e) => console.warn("sign-in", e)); else if (secure.isCode(code)) window.FUNCORD_INVITED = secure.format(code);
  meet(); keepAccount();
}
window.FunCordBack = async (ticket, state) => { const b = cameBack; cameBack = null; try { await finish(ticket, state); meet(); lookAgain(); b?.[0](); } catch (e) { b?.[1](e); } };
const ready = begin();
await ready;
window.__TAURI__ = { core: { invoke: async (c, a = {}) => { if (!commands[c]) throw "no " + c; return (await commands[c](a)) ?? null; } }, event: { listen: async (_, f) => { ear = f; for (const [e, v] of early.splice(0)) ui(e, v); } } };
ear = null;
if ("serviceWorker" in navigator && !native) navigator.serviceWorker.register("sw.js").catch(() => {});
await import("./app.js");
