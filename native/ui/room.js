// A room: everyone may share a screen, talk and show a camera at the same time.
// Screens go through the engine. Voices and cameras go through the page's own WebRTC connection to each member,
// which keeps the delay as short as the network allows.
import { t as T, called, lang } from "./i18n.js";
import { icon } from "./icons.js";
import { avatar, dress, remember, small } from "./faces.js";
import { chats } from "./chat.js";
import { line as voiceLine, wanted } from "./voice.js";
import { held as holding, onHold } from "./touch.js";
export function rooms({ invoke, engine, $, toast, show, format, home, settings, pick, fullscreen, isFull, sure, sounds: snd }) {
  const STUN = [{ urls: ["stun:stun.cloudflare.com:3478", "stun:stun.l.google.com:19302"] }];
  const SHARE = { connecting: "sConnecting", waiting: "sWaiting", asking: "sAsking", reconnecting: "sReconnecting", blocked: "sBlocked" };
  const menu = { m: null, share: false, x: 0, y: 0 };
  let me = null; // { id, who, code, name, face, mic, cam, sharing }
  const members = new Map(), tiles = new Map();
  let focused = null, numbers = 0, timer = null, sound = null, mic = null, cam = null, idle = null, statsOld = {};
  let enteredAt = 0, autoMic = false, shareStart = 0, lastViewers = null; const snap = new Map(); // for the event sounds: a picture of each person, to notice what changes
  const make = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };
  const stored = (key, value) => value === undefined ? localStorage.getItem(key) || "" : localStorage.setItem(key, value);

  // What was set for a person stays set the next time they come to this room.
  const usual = { voice: 100, mute: false, share: 100, shareMute: false };
  const prefs = (who) => { try { const { fast, ...kept } = JSON.parse(stored("p:" + who) || "{}"); return { ...usual, ...kept }; } catch { return { ...usual }; } };
  function setPref(m, change) {
    Object.assign(m.prefs, change); if (m.who) stored("p:" + m.who, JSON.stringify(m.prefs));
    heardAt(m); if (menu.m === m) renderMenu();
  }
  // One account may be in a room from several devices. They hear each other like anybody else.
  const own = (m) => m !== me && !!m.who && m.who === me?.who;
  const quiet = (m) => m.prefs.mute || silenced(m);
  const sameAs = (m) => (m.who || m.pid ? [me, ...members.values()].filter((o) => (m.who && o?.who === m.who) || (m.pid && o?.pid === m.pid)).length : 0);
  const KINDS = { pc: "computer", web: "globe", phone: "phone" }, kindOf = () => (document.body.classList.contains("app") || (document.body.classList.contains("web") && matchMedia("(pointer: coarse)").matches) ? "phone" : document.body.classList.contains("web") ? "web" : "pc");
  const where = (kind) => { const i = make("span", { className: "where", title: T("from_" + kind) }, icon(KINDS[kind])); i.setAttribute("aria-label", T("from_" + kind)); return i; };
  // A mark of this device for this server only, so nobody can follow it from one server to another.
  async function deviceMark(code) {
    let d = stored("device"); if (!d) stored("device", d = crypto.randomUUID());
    return [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(d + code)))].slice(0, 8).map((b) => b.toString(16).padStart(2, "0")).join("");
  }
  function heardAt(m) {
    if (m.gain) m.gain.gain.setTargetAtTime(quiet(m) ? 0 : m.prefs.voice / 100, sound.currentTime, 0.02);
    const t = tiles.get("share" + m.id);
    if (t) { invoke("tile_volume", { id: t.number, value: shareLevel(m) }); invoke("tile_mode", { id: t.number, fast: quick(m) }); }
  }
  // Everything one hears, voices and screens together: one volume for all, and silence at a press.
  let out = null, boost = null;
  const volumeOf = (key) => { const v = stored(key); return v === "" ? 100 : Math.max(0, Math.min(200, +v || 0)); };
  const shareLevel = (m) => (m.prefs.shareMute || silenced(m) || me?.deaf ? 0 : Math.round(Math.min(200, (m.prefs.share * volumeOf("outVolume")) / 100)));
  function loudness() { if (!out) return; out.gain.setTargetAtTime(me?.deaf ? 0 : volumeOf("outVolume") / 100, sound.currentTime, 0.02); for (const m of members.values()) heardAt(m); }
  // One press closes ears and microphone together; the next brings both back as they were.
  async function deafen() {
    if (!me) return; me.deaf = !me.deaf; loudness();
    if (me.deaf) { me.micWas = me.mic; me.mic = false; if (mic) mic.enabled = false; snd?.play("deafen"); changed(); toast(T("deafenedYou")); }
    else { const back = me.micWas && !me.mic && !silenced(me); me.micWas = false; snd?.play("undeafen"); if (back) { autoMic = true; await $("micButton").onclick(); } else changed(); } // my own, and the mic's own sound is left out here
    if (menu.m?.panel) renderMenu(true);
  }
  // The page and the engine each play a part of the sound, so both are told which speaker.
  async function speaker() {
    const id = stored("speaker"), found = id && (await navigator.mediaDevices.enumerateDevices()).find((d) => d.kind === "audiooutput" && d.deviceId === id);
    invoke("set_speaker", { name: found ? found.label : "" }); const now = sound; await now?.setSinkId?.(found ? id : "").catch(() => { if (now === sound) toast(T("speakerBad")); }); // not when one has left in the meantime
  }
  // The microphone as it goes out: see voice.js. As it is, while nothing is asked of it or the page's sound does not run.
  let shaping = 0, watcher = null, probe = null, hearing = false; const spoken = () => boost?.track || mic;
  async function shape() {
    const t = mic, s = sound, turn = ++shaping; if (!t || !s) return; s.onstatechange = () => { if (s === sound) shape(); };
    const next = s.state === "running" ? await voiceLine(s, t, volumeOf("inVolume"), watcher && me.mic ? (d) => watcher?.(d) : null) : null; if (turn !== shaping || t !== mic || s !== sound) return next?.close();
    const old = boost; boost = next; me.meter = meter(next ? next.last : s.createMediaStreamSource(new MediaStream([t]))); for (const m of members.values()) m.voice?.replaceTrack(spoken()).catch(() => {}); old?.close(); if (hearing) boost?.hear(true);
  }
  // Everything about the voice runs at the rate its noise filter knows. Firefox opens a microphone only at the rate of the device.
  const context = () => { try { return new AudioContext({ latencyHint: "interactive", ...("mozInnerScreenX" in window ? {} : { sampleRate: 48000 }) }); } catch { return new AudioContext({ latencyHint: "interactive" }); } };
  const micOptions = () => ({ echoCancellation: true, noiseSuppression: !wanted().clean, autoGainControl: true });
  // The settings show how loud one is right now: from the open microphone, or from one opened only for this. Null ends it.
  let listening = 0; async function listen(f) {
    const turn = ++listening; watcher = f; probe?.stop(); probe = null; if (!f) { hearing = false; if (mic) await shape(); return; } if (me?.mic && mic) return shape();
    const s = context(); let t; try { t = await openDevice("audio", "mic", micOptions()); } catch (e) { s.close(); if (turn === listening) trouble(e, "aMic"); return; }
    const line = turn === listening ? await voiceLine(s, t, volumeOf("inVolume"), (d) => watcher?.(d)) : null, stop = () => { t.stop(); line?.close(); s.close().catch(() => {}); }; if (turn !== listening) return stop(); probe = { line, stop }; if (hearing) line?.hear(true);
  }
  const hear = (on) => { hearing = on; (probe?.line || boost)?.hear(on); };
  // Something about the voice was set differently. `open`: also what is asked of the browser itself.
  async function revoice(open) { if (mic) await (open ? openMic().catch((e) => trouble(e, "aMic")) : shape()); if (watcher && !(me?.mic && mic)) await listen(watcher); }
  const gateMoved = () => { boost?.limit(); probe?.line?.limit(); };
  function amplify() { const v = volumeOf("inVolume"); if (boost) boost.volume(v); else if (v !== 100) shape(); }
  // Less delay, unless the settings say quality for all. For one person it is changed only until one leaves the server.
  const quick = (m) => me?.modes.get(m.who || m.id) ?? stored("watchMode") !== "sharp";
  function setMode(m, fast) { me.modes.set(m.who || m.id, fast); setPref(m, {}); }
  // Cameras lie beside the screens, unless the settings, or the options of one of them, say below.
  const above = (m) => m.large ?? stored("camPlace") !== "below";
  // Closing a screen lasts for this stay only: every visit starts with all of them. Nothing closed is downloaded.
  const closed = new Set();
  const place = (m) => m.who + m.dev; // the same after a new connection
  function setClosed(m, yes) { if (yes) closed.add(place(m)); else closed.delete(place(m)); syncTiles(); }

  // ---- Saved rooms: who is inside each, seen without entering ----
  const outside = new Map(); // by code: { people, online, banned }
  let chosen = null, drawn = "", fresh = ""; // fresh: just joined, and not heard from yet
  const clocks = new Map(); // by code: how far the server's clock is from this one's
  const belong = new Map(); // by code: everybody who saved the server, by who they are
  function presence({ code, now, last, members: all, member, gone, ...v }) {
    if (all) belong.set(code, new Map(all.map((m) => [m.pid, m]))); else if (member) belong.get(code)?.set(member.pid, member); else if (gone) belong.get(code)?.delete(gone); if (all || member || gone) return onPeople();
    if (now) clocks.set(code, now - Date.now()); chat.presence({ code, last, you: v.you, role: v.role }); if (v.chats) stored("chats:" + code, JSON.stringify(v.chats)); const known = outside.get(code) || {}; outside.set(code, v.role !== undefined ? { ...known, ...v } : { role: known.role, ...v }); if (v.rooms) stored("rooms:" + code, JSON.stringify(v.rooms)); if (typeof v.icon === "string") stored("icon:" + code, v.icon); if (v.banned && fresh === code) toast(T("wasBanned")); if (fresh === code && v.role === undefined) fresh = ""; named(code, v.name); renderRooms(); onPeople();
  }
  // A server holds one or more rooms. The first has no name of its own until an admin gives it one.
  const placesOf = (code) => { const live = (code === me?.code && me.rooms) || outside.get(code)?.rooms; if (live) return live; try { const l = JSON.parse(stored("rooms:" + code)); if (l.length) return l; } catch {} return [{ id: "main", name: "" }]; };
  const placeName = (r) => r?.name || T("mainRoom");
  // Places for text alone. A server from before 3.6 has none.
  const chatsOf = (code) => { const live = outside.get(code)?.chats; if (live) return live; try { return JSON.parse(stored("chats:" + code)) || []; } catch { return []; } }, chatName = (r) => r?.name || T("mainChat");
  let onPeople = () => {}, folk = { deeds: () => [], profile() {}, members() {} }, mate = () => null;
  const chat = chats({ invoke, $, toast, sounds: snd, who: (p) => folk.profile(p), deeds: (p) => folk.deeds(p), menu: (...a) => actions(...a), sure, mayManage: (code) => mayArrange(code), changed: () => { renderRooms(); onPeople(true); if (me) layout(); },
    titleOf: (code, at) => { if (code[0] === "@") return { name: called(mate(code.slice(1))?.name), mate: true }; const c = chatsOf(code).find((r) => r.id === at); return c ? { name: chatName(c) } : { name: placeName(placesOf(code).find((r) => r.id === at)), room: true }; } });
  const talk = (code, at) => (chat.is(code, at) ? chat.hide() : chat.show(code, at)), overlay = matchMedia("(max-width:1080px)"); // where there is no room beside the pictures, the chat lies over them
  $("chatToggle").onclick = () => me && talk(me.code, me.at || placesOf(me.code)[0].id); overlay.onchange = () => { if (me) layout(); };
  // How long somebody has been in a room, by the server's clock.
  const lasted = (code, since) => { const s = Math.max(0, Math.floor((Date.now() + (clocks.get(code) || 0) - since) / 1000)), two = (n) => String(n).padStart(2, "0"), h = Math.floor(s / 3600); return `${h ? h + ":" + two(Math.floor(s / 60) % 60) : Math.floor(s / 60)}:${two(s % 60)}`; };
  setInterval(() => { if (!document.hidden) for (const e of document.querySelectorAll(".timer")) e.textContent = lasted(e.dataset.code, +e.dataset.since); }, 1000);
  const here = (code, at) => code === me?.code && at === (me.at || placesOf(code)[0].id);
  // Who is in one room. One's own room is known first hand, the others from outside.
  function peopleAt(code, at) {
    if (here(code, at)) return [me, ...members.values()];
    const first = placesOf(code)[0].id; return (outside.get(code)?.people || []).filter((p) => (p.at || first) === at && !(code === me?.code && p.pid === me.pid && (!p.dev || p.dev === me.dev)));
  }
  // "in" a room of the server, "open": only the program, or "" when they are away.
  const reach = (code, pid) => (!pid ? "" : insideOf(code).some((p) => p.pid === pid) ? "in" : outside.get(code)?.online?.some((p) => p.pid === pid) ? "open" : "");
  function membersOf(code) { const all = new Map(); for (const p of [...(belong.get(code)?.values() || []), ...(outside.get(code)?.online || []), ...insideOf(code)]) if (p.pid && p.name !== "…") { const o = all.get(p.pid); all.set(p.pid, { pid: p.pid, name: p.name, face: p.face || "", handle: p.handle || o?.handle || "" }); } return [...all.values()]; }
  const member = (code, pid) => membersOf(code).find((p) => p.pid === pid), pidIn = (code) => (code && code === me?.code ? me.pid : outside.get(code)?.you) || "";
  const roleOf = (code, pid) => (code === me?.code ? rank(pid) : pid && pid === pidIn(code) ? outside.get(code)?.role || "" : "");
  const mayArrange = (code) => !!outside.get(code)?.role || (code === me?.code && !!rank(me.pid));
  const arrange = (code, what) => invoke("room_arrange", { code, what });
  // The server's own picture, set by an admin for everyone. Known from last time until the server answers.
  const iconOf = (code) => { const k = stored("icon:" + code); return /^[0-9a-f]{32}$/.test(k) ? k : ""; };
  async function setIcon(code, face) { try { const key = face ? await invoke("server_face", { code, face }) : ""; if (key) remember(key, face); await arrange(code, { t: "icon", name: key }); } catch { toast(T("iconFailed")); } }
  let iconFor = ""; const pickIcon = (code) => { iconFor = code; $("iconFile").click(); };
  $("iconFile").onchange = async () => { const f = $("iconFile").files[0], code = iconFor; $("iconFile").value = ""; if (!f) return; let face; try { face = await small(f); } catch { return toast(T("badFace")); } setIcon(code, face); };
  $("iconPick").onclick = $("iconChange").onclick = () => me && pickIcon(me.code); $("iconDrop").onclick = () => me && setIcon(me.code, "");
  // The room one was in last, or the one where most people are.
  function bestPlace(code) { const all = placesOf(code), n = (r) => peopleAt(code, r.id).length, full = [...all].sort((a, b) => n(b) - n(a))[0]; return n(full) ? full : all.find((r) => r.id === stored("at:" + code)) || all[0]; }
  // The room's name as an admin set it. What one calls it for oneself stays, until it is changed for everyone again.
  async function named(code, name) {
    if (!name || (code === me?.code && me.call) || stored("named:" + code) === name) return; stored("named:" + code, name);
    if (me?.code === code) { me.room = name; titled(); }
    await invoke("room_rename", { code, name }); await home();
  }
  const headsOf = (list) => new Set(list.map((p) => p.pid || p)).size; // people, not devices
  const insideOf = (code) => placesOf(code).flatMap((r) => peopleAt(code, r.id));
  const stateOf = (code) => { const o = outside.get(code), n = headsOf(insideOf(code)); return o?.banned ? T("bannedHere") : !o?.people && code !== me?.code ? T("looking") : n ? T("inside", n) : T("nobody"); };
  let onServer = () => {}, held = null; // held: somebody is being dragged to another room
  function renderRooms() {
    if (held) { held.later = true; return; }
    const list = settings().rooms, mates = document.body.dataset.list === "mates"; if (!list.some((r) => r.code === chosen)) chosen = list[0]?.code || null;
    const now = JSON.stringify([lang, list, chosen, mates, [...outside], chat.at(), list.map((r) => chat.any(r.code)), me?.code, me?.at, me?.rooms, me?.roles, me && [me, ...members.values()].map((m) => [m.id, m.name, m.face, m.sharing, m.mic, m.deaf, m.kind, silenced(m)]), document.body.dataset.view]);
    if (now === drawn) return; drawn = now;
    const inRoom = document.body.dataset.view === "room", focus = document.activeElement?.closest?.("#roomList li,#serverList button")?.dataset;
    const key = focus && (focus.at ? `#roomList [data-at="${focus.at}"]` : `#serverList [data-code="${focus.code}"]`);
    // The servers
    $("serverList").replaceChildren(...list.map((s) => {
      const n = headsOf(insideOf(s.code)), b = make("button", { title: s.name + (n ? " · " + T("inside", n) : ""), onclick: () => { chosen = s.code; if (!me && chat.at() && chat.at().code !== s.code) chat.hide(); onServer(); if (!me) show("home"); renderRooms(); } }, avatar(s.name, iconOf(s.code), s.code));
      b.dataset.code = s.code; b.setAttribute("aria-label", s.name); b.setAttribute("aria-pressed", String(!mates && s.code === chosen)); b.classList.toggle("here", s.code === me?.code); if (n) b.append(make("span", { className: "badge", textContent: n })); if (chat.any(s.code).length) b.append(make("span", { className: "news", title: T("chatNews") }));
      b.oncontextmenu = (e) => { e.preventDefault(); openMenu({ saved: s }, false, e.clientX, e.clientY); };
      return b;
    }));
    // The rooms of the one that is looked at
    const many = (p, l) => p.kind && p.pid && l.filter((x) => x.pid === p.pid).length > 1; const s = list.find((r) => r.code === chosen), o = s && (outside.get(s.code) || {}), mine = s && mayArrange(s.code), places = s ? placesOf(s.code) : [];
    $("paneName").textContent = mates ? T("friends") : s?.name || T("servers"); for (const b of $("paneHead").querySelectorAll("button")) b.remove(); if (s && !mates && !o.banned) { const b = make("button", { className: "bare", id: "membersButton", title: T("members"), onclick: () => folk.members(s.code) }, icon("people")); b.setAttribute("aria-label", T("members")); $("paneHead").append(b); } if (s && !mates) $("paneHead").append(dots((x, y) => openMenu({ saved: s }, false, x, y)));
    const everyone = s ? insideOf(s.code) : [], texts = s && !o.banned ? chatsOf(s.code) : [], speaks = !!o?.chats;
    const head = (text, id, add) => { const b = make("button", { className: "bare", id, title: T(id), onclick: add }, icon("plus")); b.setAttribute("aria-label", T(id)); return make("li", { className: "head" }, make("small", { textContent: T(text) }), ...(mine ? [b] : [])); };
    const bubble = (r) => { const b = make("button", { className: "talk" + (chat.unread(s.code, r.id) ? " unread" : ""), title: T("chatOf", placeName(r)), onclick: () => talk(s.code, r.id) }, icon("chat")); b.setAttribute("aria-label", b.title); b.setAttribute("aria-pressed", String(chat.is(s.code, r.id))); return b; };
    $("roomList").replaceChildren(...(speaks && (texts.length || mine) ? [head("chats", "addChat", () => addPlace(s.code, true))] : []), ...texts.map((r, i) => {
      const li = make("li", { className: "text" + (chat.is(s.code, r.id) ? " chosen" : "") + (chat.unread(s.code, r.id) ? " unread" : ""), tabIndex: 0, onclick: (e) => { if (!e.target.closest(".dots")) chat.show(s.code, r.id); }, onkeydown: (e) => { if (e.key === "Enter" && e.target === li) chat.show(s.code, r.id); } }); li.dataset.chat = r.id; li.dataset.code = s.code;
      const open = (x, y) => actions(chatName(r), [["pen", T("placeRename"), () => askName(T("placeRename"), chatName(r), (name) => arrange(s.code, { t: "room-name", at: r.id, name }))], ...(i ? [["up", T("placeUp"), () => order(s.code, r.id, i - 1, texts)]] : []), ...(i < texts.length - 1 ? [["down", T("placeDown"), () => order(s.code, r.id, i + 1, texts)]] : []), ["bin", T("chatDrop"), () => sure(T("placeDropTitle", chatName(r)), T("chatDropText"), T("drop"), () => { arrange(s.code, { t: "room-drop", at: r.id }); if (chat.is(s.code, r.id)) chat.hide(); }, true), true]], x, y);
      li.oncontextmenu = (e) => { e.preventDefault(); if (mine) open(e.clientX, e.clientY); };
      li.append(make("div", { className: "top" }, icon("hash"), make("b", { textContent: chatName(r) }), ...(mine ? [dots(open)] : []))); return li;
    }), ...(s && !o.banned ? [head("rooms", "addPlace", () => addPlace(s.code))] : []), ...(o?.banned ? [make("li", { className: "note", textContent: T("bannedHere") })] : places.map((r, i) => {
      const people = peopleAt(s.code, r.id), heads = headsOf(people), now = here(s.code, r.id), since = people.length && o.rooms?.find((x) => x.id === r.id)?.since, li = make("li", { className: now ? "here" : "", tabIndex: 0 }); li.dataset.at = r.id; li.dataset.code = s.code;
      li.onclick = (e) => { if (e?.target.closest(".talk")) return; if (now) { if (chat.at() && overlay.matches) chat.hide(); } else if (!li.closest(".dropped")) { if (chat.at()) chat.hide(); enterPlace(s, r.id); } }; li.onkeydown = (e) => { if (e.key === "Enter" && e.target === li) li.onclick(); };
      const open = (x, y) => actions(placeName(r), [...(speaks ? [["chat", T("chatOf", placeName(r)), () => chat.show(s.code, r.id)]] : []), ...(now ? [] : [["door", T("goPlace"), () => enterPlace(s, r.id)]]), ...(mine ? [["pen", T("placeRename"), () => askName(T("placeRename"), placeName(r), (name) => arrange(s.code, { t: "room-name", at: r.id, name }))], ...(i ? [["up", T("placeUp"), () => order(s.code, r.id, i - 1)]] : []), ...(i < places.length - 1 ? [["down", T("placeDown"), () => order(s.code, r.id, i + 1)]] : [])] : []), ...(mine && places.length > 1 ? [["bin", T("placeDrop"), () => { const go = () => arrange(s.code, { t: "room-drop", at: r.id }); if (peopleAt(s.code, r.id).length || chat.written(s.code, r.id)) sure(T("placeDropTitle", placeName(r)), T("placeDropText"), T("drop"), go, true); else go(); }, true]] : [])], x, y), any = !now || mine || speaks;
      li.oncontextmenu = (e) => { e.preventDefault(); if (any) open(e.clientX, e.clientY); };
      li.append(make("div", { className: "top", title: mine && places.length > 1 ? T("dragPlace") : "", onpointerdown: (e) => mine && places.length > 1 && e.pointerType !== "touch" && !e.target.closest("button") && sort(e, li, s.code, r.id) }, icon("sound"), make("b", { textContent: placeName(r) }), ...(since ? [timer_(s.code, since, heads)] : people.length ? [make("span", { className: "count", title: T("inside", heads) }, icon("user"), String(heads))] : []), ...(speaks ? [bubble(r)] : []), ...(any ? [dots(open)] : [])));
      for (const p of people) {
        const self = p === me, row = make("div", { className: "inside", title: self ? T("dragMe") : mine ? T("dragThem") : "" }, avatar(p.name, p.face, s.code), make("span", { textContent: called(p.name) }), ...(many(p, everyone) ? [where(p.kind)] : []), ...(now && silenced(p) ? [icon("micOff")] : now && p.name !== "…" && !p.mic ? [icon("micOff")] : []), ...(now && p.deaf ? [icon("earsOff")] : []), ...(p.sharing ? [make("span", { className: "tag", textContent: T("live") })] : []));
        if (now) row.dataset.id = p.id; if ((self || mine) && places.length > 1 && p.pid) { row.classList.add("free"); row.onpointerdown = (e) => lift(e, row, s.code, r.id, p, self); }
        onHold(row, (x, y) => { const m = now && !self && members.get(p.id); if (self || m) openMenu(self ? me : m, false, x, y); else actions(called(p.name), [...folk.deeds({ ...p, code: s.code }), ...appoint(s.code, p), ...(mine ? carries(s.code, r.id, p) : [])], x, y); });
        li.append(row);
      }
      return li;
    })), ...(o?.online?.length && !o.banned ? [make("li", { className: "apart" }, make("small", { textContent: T("online") }), ...o.online.map((p) => onHold(make("div", { className: "inside online" }, avatar(p.name, p.face, s.code), make("span", { textContent: called(p.name) })), (x, y) => actions(called(p.name), [...folk.deeds({ ...p, code: s.code }), ...appoint(s.code, p)], x, y))))] : []));
    if (key) document.querySelector(key)?.focus({ preventScroll: true });
    chat.titled(); $("chatToggle").hidden = !me || !outside.get(me.code)?.chats; if (me) { const at = me.at || placesOf(me.code)[0].id; $("chatToggle").classList.toggle("unread", chat.unread(me.code, at)); $("chatToggle").setAttribute("aria-pressed", String(chat.is(me.code, at))); }
    const now2 = chat.at(); if (now2 && outside.get(now2.code)?.chats && ![...chatsOf(now2.code), ...placesOf(now2.code)].some((r) => r.id === now2.at)) chat.hide(); // it was removed
    if (me) { titled(); if ($("manage").open) renderManage(); }
    // The middle, before entering
    const r2 = s, people = r2 ? insideOf(r2.code).filter((p, i, l) => !p.pid || l.findIndex((x) => x.pid === p.pid) === i) : [];
    const best = r2 && bestPlace(r2.code); $("noRooms").hidden = !!r2; $("lobby").hidden = !r2; if (!inRoom) $("roomName").textContent = ""; if (!r2) return;
    if ($("lobby").dataset.code !== r2.code) { $("lobby").dataset.code = r2.code; $("lobby").style.animation = "none"; void $("lobby").offsetWidth; $("lobby").style.animation = ""; }
    $("lobbyName").textContent = r2.name; $("lobbyState").textContent = stateOf(r2.code);
    $("lobbyPeople").replaceChildren(...people.map((p) => onHold(make("div", { className: "guest" }, avatar(p.name, p.face, r2.code), ...(p.sharing ? [make("span", { className: "tag", textContent: T("live") })] : []), make("span", { textContent: called(p.name) })), (x, y) => actions(called(p.name), folk.deeds({ ...p, code: r2.code }), x, y))));
    $("lobbyOnline").replaceChildren(...(o.online?.length ? [make("span", { textContent: T("online") + ":" }), ...o.online.map((p) => make("span", {}, avatar(p.name, p.face, r2.code), called(p.name)))] : []));
    $("lobbyJoin").textContent = places.length > 1 ? T("enterPlace", placeName(best)) : T(people.length ? "joinThem" : "join"); $("lobbyJoin").hidden = $("lobbyCopy").hidden = !!o.banned;
    $("lobbyChat").hidden = !speaks || !texts.length; $("lobbyChat").classList.toggle("unread", !!texts.length && chat.unread(r2.code, texts[0].id)); $("lobbyChat").onclick = () => chat.show(r2.code, texts[0].id);
    $("lobbyJoin").onclick = () => go(r2.code, r2.name, best.id); $("lobbyCopy").onclick = () => copyRoom(r2.code);
  }
  const copyRoom = async (code) => { await invoke("clipboard", { text: await invoke("invite", { code }) }); toast(T("codeCopied")); };
  const moveTo = (r2, at) => sure(T("moveTitle", r2.name), T("moveText", me.room), T("move"), () => go(r2.code, r2.name, at));
  // Within the server one changes rooms at once; into another server only after a question.
  function enterPlace(s, at) { if (!me) return go(s.code, s.name, at); if (me.code !== s.code) return moveTo(s, at); if (me.at !== at) invoke("room_go", { at }); }
  const addPlace = (code, text) => askName(T(text ? "addChat" : "addPlace"), "", (name) => arrange(code, { t: "room-add", name, ...(text ? { chat: true } : {}) }));
  function timer_(code, since, heads) { const e = make("span", { className: "timer", dir: "ltr", title: T("inside", heads), textContent: lasted(code, since) }); Object.assign(e.dataset, { code, since }); return e; }
  function askName(title, value, then) { $("renameTitle").textContent = title; $("renameName").value = value; $("renameForm").onsubmit = (e) => { e.preventDefault(); const name = $("renameName").value.trim().slice(0, 32); $("renameBox").close(); if (name) then(name); }; $("renameBox").showModal(); $("renameName").select(); }
  function carry(code, from, p, x, y) { actions(T("carryTo", called(p.name)), carries(code, from, p), x, y); }
  const carries = (code, from, p) => placesOf(code).filter((r) => r.id !== from).map((r) => ["sound", placeName(r), () => take(code, p, r.id, p === me)]);
  // The owner shares the management with anybody who is in the server, in whichever room, or only has the program open.
  const appoint = (code, p) => { if (me?.code !== code || rank(me.pid) !== "owner" || !p.pid || p.pid === me.pid) return []; const is = rank(p.pid) === "admin"; return [["shield", T(is ? "dropAdmin" : "makeAdmin"), () => invoke("room_admin", { pid: p.pid, on: !is, name: p.name })]]; };
  addEventListener("dragstart", (e) => e.preventDefault()); // a picture is not carried off by itself: the person it shows is
  function take(code, p, at, self) { if (self) enterPlace({ code }, at); else arrange(code, { t: "move", pid: p.pid, ...(p.id ? { id: p.id } : {}), at }); }
  // Something in the list is picked up. `aim` says for a position: [the room it would land on, the mark it gets], or nothing.
  function pull(e, el, aim, drop) {
    if (e.button !== 0) return; const x0 = e.clientX, y0 = e.clientY, box = el.getBoundingClientRect(); let ghost = null, over = null;
    const mark = (to) => { if (to?.[0] === over?.[0] && to?.[1] === over?.[1]) return; over?.[0].classList.remove(over[1]); to?.[0].classList.add(to[1]); over = to; };
    const move = (e) => {
      if (!ghost) { if (Math.hypot(e.clientX - x0, e.clientY - y0) < 6) return; held = {}; ghost = el.cloneNode(true); ghost.classList.add("ghost"); ghost.style.width = box.width + "px"; document.body.append(ghost); el.classList.add("lifted"); document.body.classList.add("carrying"); }
      ghost.style.translate = `${box.left + e.clientX - x0}px ${box.top + e.clientY - y0}px`; mark(aim(e));
    };
    const end = (e) => {
      for (const [n, f] of [["pointermove", move], ["pointerup", end], ["pointercancel", end], ["keydown", esc]]) removeEventListener(n, f, true); if (!ghost) return;
      const to = e.type === "pointerup" && over; mark(null); ghost.remove(); el.classList.remove("lifted"); document.body.classList.remove("carrying"); held = null; drawn = "";
      $("roomList").classList.add("dropped"); setTimeout(() => $("roomList").classList.remove("dropped"), 50); // letting go is not a click
      renderRooms(); if (to) drop(to[0].dataset.at, to[1]);
    };
    const esc = (e) => { if (e.key === "Escape") { e.stopPropagation(); end(e); } };
    for (const [n, f] of [["pointermove", move], ["pointerup", end], ["pointercancel", end], ["keydown", esc]]) addEventListener(n, f, true);
  }
  // Oneself, or by an admin anybody, onto another room.
  function lift(e, row, code, from, p, self) { pull(e, row, (e) => { const li = document.elementFromPoint(e.clientX, e.clientY)?.closest?.("#roomList li[data-at]"); return li && li.dataset.at !== from ? [li, "target"] : null; }, (at) => take(code, p, at, self)); }
  // A room, by an admin, to another place in the list: a line shows where.
  function sort(e, li, code, id) {
    const all = placesOf(code).map((r) => r.id), was = all.indexOf(id);
    pull(e, li, (e) => {
      const list = $("roomList").getBoundingClientRect(); if (e.clientX < list.left - 40 || e.clientX > list.right + 40) return null;
      const rest = [...document.querySelectorAll("#roomList li[data-at]")].filter((x) => x.dataset.at !== id), next = rest.findIndex((x) => { const r = x.getBoundingClientRect(); return e.clientY < r.top + r.height / 2; }), to = next < 0 ? rest.length : next;
      return to === was ? null : next < 0 ? [rest.at(-1), "after"] : [rest[next], "before"];
    }, (at, side) => order(code, id, all.filter((x) => x !== id).indexOf(at) + (side === "after")));
  }
  function order(code, id, to, list = placesOf(code)) { const ids = list.map((r) => r.id).filter((x) => x !== id); ids.splice(to, 0, id); arrange(code, { t: "room-order", ids }); }
  // The title: the server, and which of its rooms.
  function titled() { const all = placesOf(me.code); $("roomName").replaceChildren(make("span", { textContent: me.room, dir: "auto" }), ...(all.length > 1 ? [make("i"), make("small", { textContent: placeName(all.find((r) => r.id === me.at)), dir: "auto" })] : [])); }
  // A code or an invitation: the server joins the list and is shown, and one speaks only after pressing a room.
  async function visit(text) {
    const code = format(text), known = settings().rooms.find((r) => r.code === code); if (!/^([0-9A-Z]{4}-){3}[0-9A-Z]{4}(@|$)/.test(code)) return toast(T("badCode"));
    if (!known) { stored("named:" + code, ""); outside.delete(code); fresh = code; toast(T("visited")); await invoke("room_save", { code, name: T("room") }); await home(); }
    chosen = settings().rooms.find((r) => r.code === code)?.code || chosen; onServer(); if (!me) show("home"); else if (document.body.classList.contains("noSide")) $("sideButton").click(); renderRooms();
  }
  // Leaves the room one is in, if any, and enters this one.
  let private_ = false; // the room that is entered now is a call between two
  async function call_(code, name) { await goodbye(); private_ = true; await go(code, name); private_ = false; }
  async function go(code, name, at) { if (me && me.code === format(code)) return; await goodbye(); await enter(code, name, at); }

  // ---- The owner and the admins ----
  const rank = (pid) => (!pid || !me?.roles || me.call ? "" : pid === me.roles.owner ? "owner" : me.roles.admins.some((a) => a.pid === pid) ? "admin" : "");
  const mayRemove = (m) => m !== me && !!rank(me.pid) && rank(m.pid) !== "owner" && (!rank(m.pid) || rank(me.pid) === "owner");
  // Silenced by an admin: nobody's program plays them, and their own microphone stays off.
  const silenced = (m) => !!m.pid && !!me?.roles?.mutes.some((x) => x.pid === m.pid);
  function roles({ owner, admins, bans, mutes = [], name = "", rooms }) {
    if (owner === undefined) return; const was = silenced(me), before = me.roles; me.roles = { owner, admins, bans, mutes }; me.rooms = rooms; if (rooms) stored("rooms:" + me.code, JSON.stringify(rooms));
    if (before) for (const a of admins) if (!before.admins.some((x) => x.pid === a.pid)) { if (a.pid === me.pid) toast(T("youAdmin")); else if (owner === me.pid) toast(T("isAdmin", called(a.name))); }
    named(me.code, name);
    // Those who only look at the server know it by the name that is kept there, so the first of its admins to enter puts it there.
    if (!name && rank(me.pid) && !me.told && !["روم", "Room", "سيرفر", "Server"].includes(me.room)) { me.told = true; stored("named:" + me.code, me.room); invoke("room_name", { name: me.room }); }
    for (const m of members.values()) heardAt(m);
    if (silenced(me) !== was) { if (!was && me.mic) { me.mic = false; if (mic) mic.enabled = false; changed(); } toast(T(was ? "unsilencedYou" : "silencedYou")); }
    renderMembers(); renderManage();
  }
  function renderManage() {
    const mine = rank(me?.pid); $("manageButton").hidden = !mine; if (!mine) { if ($("manage").open) $("manage").close(); return; }
    const row = (p, text, fn) => make("li", {}, make("div", {}, make("b", { textContent: called(p.name) })), ...(text ? [make("button", { textContent: text, onclick: fn })] : []));
    if (!$("iconNow").firstChild) $("iconNow").append(make("span")); dress($("iconNow").firstChild, me.room, iconOf(me.code), me.code); $("iconDrop").hidden = !iconOf(me.code);
    $("adminList").replaceChildren(...me.roles.admins.map((a) => row(a, mine === "owner" ? T("dropAdmin") : "", () => invoke("room_admin", { pid: a.pid, on: false, name: "" }))));
    const seen = new Set(), could = mine === "owner" ? [...insideOf(me.code), ...(outside.get(me.code)?.online || [])].filter((p) => p.pid && p.name !== "…" && !rank(p.pid) && !seen.has(p.pid) && seen.add(p.pid)) : [];
    $("couldList").replaceChildren(...could.map((p) => { const li = row(p, T("makeAdmin"), appoint(me.code, p)[0][2]); li.prepend(avatar(p.name, p.face, me.code)); return li; })); $("noCould").hidden = mine !== "owner" || could.length > 0; $("could").hidden = mine !== "owner";
    $("muteList").replaceChildren(...me.roles.mutes.map((x) => row(x, T("unmute"), () => invoke("room_mute", { pid: x.pid, on: false, name: "" })))); $("noMutes").hidden = me.roles.mutes.length > 0;
    if (document.activeElement !== $("manageName")) $("manageName").value = me.room;
    $("banList").replaceChildren(...me.roles.bans.map((b) => row(b, T("unban"), () => invoke("room_unban", { pid: b.pid }))));
    $("noAdmins").hidden = me.roles.admins.length > 0; $("noBans").hidden = me.roles.bans.length > 0;
  }
  const ban = (m) => sure(T("banTitle", called(m.name)), T("banText"), T("banYes"), () => invoke("room_remove", { id: m.id, ban: true, name: m.name }), true);
  const nameAll = (name) => { name = name.trim(); if (!name || !me || name === stored("named:" + me.code)) return; invoke("room_name", { name }); toast(T("renamedAll")); };
  $("manageNameForm").onsubmit = (e) => { e.preventDefault(); nameAll($("manageName").value); $("manageName").blur(); };
  $("manageButton").onclick = () => { renderManage(); $("manage").showModal(); };

  // ---- Coming and going ----
  async function enter(input, name, at = "") {
    let r; try { r = await engine("room_enter", { code: format(input), at }); } catch { return toast(T("badCode")); }
    const code = r.code, dev = await deviceMark(code);
    me = { id: r.id, who: r.share, code, name: settings().name, handle: settings().handle, face: settings().faceKey, mic: false, cam: false, sharing: false, at, deaf: false, dev, kind: kindOf(), modes: new Map(), call: private_ || stored("call") === code }; private_ = false; stored("call", me.call ? code : ""); document.body.classList.toggle("calling", me.call); if (!me.call) { chosen = code; onServer(); }
    roomName(name || settings().rooms.find((x) => x.code === code)?.name || T("room"));
    sound = context();
    out = sound.createGain(); out.connect(sound.destination); loudness(); speaker();
    document.body.dataset.code = code; focused = null; statsOld = {}; closed.clear(); $("shareInfo").textContent = "";
    $("manageButton").hidden = true;
    show("room"); renderBar(); syncTiles(); showCard();
    timer = setInterval(tick, 1000); navigator.mediaDevices?.enumerateDevices().catch(() => {}); // the first look at the devices is slow: done now, not when the camera is pressed
    enteredAt = performance.now(); snap.clear(); shareStart = 0; lastViewers = null;
    autoMic = stored("micOn") !== "off"; if (autoMic) $("micButton").onclick();
    if (!me.call) snd?.play("join"); // my own coming in, the sound everyone in the room hears too
  }
  async function roomName(name) { me.room = name; titled(); if (me.call) return; await invoke("room_save", { code: me.code, name }); await home(); if (me) renderMembers(); }
  async function leave(message) {
    if (!me) return;
    snd?.play("out"); snap.clear();
    // Nothing is kept of a call between two.
    if (me.call) for (const k of ["call", ...["named:", "at:", "rooms:", "chats:", "icon:"].map((k) => k + me.code)]) localStorage.removeItem(k); else chosen = me.code; document.body.classList.remove("calling"); me.card?.el.remove(); for (const d of document.querySelectorAll("#manage[open],#sure[open],#picker[open]")) d.close();
    me = null; clearInterval(timer); clearTimeout(idle); clearTimeout(barsIdle); idle = 0; near = false; closeMenu();
    for (const m of [...members.values()]) forget(m);
    for (const t of [mic, cam]) t?.stop(); mic = cam = boost = null;
    for (const t of tiles.values()) t.el.remove(); tiles.clear(); placed = ""; send({ places: [], holes: [], quiet: false });
    sound?.close(); sound = null; solo = false; document.body.classList.remove(...AWAY, "solo", "float", "dockAway");
    if (isFull()) await fullscreen(false);
    if (message) toast(message); if (chat.at() && placesOf(chat.at().code).some((r) => r.id === chat.at().at)) chat.hide(); // a room's own chat goes with the room
    show("home"); renderRooms(); await engine("room_leave"); home();
  }
  async function goodbye() { if (!me) return; me.moving = true; for (const id of members.keys()) await say(id, { k: "bye" }); await leave(); }
  // What those outside see. The picture's key goes only to rooms where it is shown.
  async function showCard() { const c = await invoke("room_card", { sharing: me.sharing, kind: me.kind, dev: me.dev }); if (me && c && me.shown !== c.face) { me.shown = c.face; tellAll(); } }
  async function profile() { if (!me) return renderRooms(); me.name = settings().name; me.face = settings().faceKey; await showCard(); if (me) { tellAll(); renderMembers(); } }
  const say = (to, value) => invoke("room_say", { to, value });
  const tellAll = () => { for (const id of members.keys()) say(id, state()); };
  const state = () => ({ k: "state", name: me.name, handle: settings().handle || "", face: me.shown || "", who: me.who, mic: me.mic, cam: me.cam, sharing: me.sharing, deaf: me.deaf, room: me.room, kind: me.kind, dev: me.dev, share: me.share || me.who });

  function meet(id) {
    let m = members.get(id);
    if (m) { m.leaving = 0; return m; }
    m = { id, name: "…", who: "", dev: "", face: "", prefs: { ...usual }, n: Math.floor(Math.random() * 1e6) * 100, level: 0 };
    members.set(id, m);
    if (me.id > id) dial(m); // one side calls, so the two never collide
    return m;
  }
  function forget(m) {
    hang(m); members.delete(m.id); m.card?.el.remove(); if (menu.m === m) closeMenu();
    if (me) { syncTiles(); renderMembers(); if (me.call && !members.size && !me.moving) leave(T("callEnded")); }
  }
  async function heard({ t, id, ids, from, v, code, ...more }) {
    if (!me) return;
    if (t === "removed") return leave(T(more.ban ? "wasBanned" : "wasKicked"));
    if (t === "full") return toast(T("roomFull"));
    if (t === "fatal") return leave(T(code === 4008 ? "roomFull" : "elsewhere"));
    if (t === "welcome") {
      if (more.moved) { focused = null; for (const m of [...members.values()]) forget(m); snd?.play("moved"); enteredAt = performance.now(); snap.clear(); } // another room: nobody from the last one
      me.at = more.at || "main"; stored("at:" + me.code, me.at);
      for (const m of members.values()) if (!ids.includes(m.id)) m.leaving ||= Date.now();
      ids.forEach(meet); for (const p of more.people || []) members.get(p.id).pid = p.pid;
      me.pid = more.you; roles(more); tellAll();
    }
    if (t === "roles") roles(more);
    if (t === "join") { const m = meet(id); m.pid = more.pid; m.later = true; say(id, state()); }
    // Someone whose introduction service blinked is still here as long as their voice arrives.
    if (t === "leave" && members.has(id)) { if (more.removed) forget(members.get(id)); else members.get(id).leaving = Date.now(); }
    if (t === "say" && v) {
      const m = meet(from);
      if (v.k === "state") {
        const who = String(v.who || "").slice(0, 40);
        const dev = /^[0-9a-f]{16}$/.test(v.dev) ? v.dev : "";
        // The same device came in a second time (another tab): that one is the newer.
        if (who === me.who && dev === me.dev && m.later) return leave(T("elsewhere"));
        if (who !== m.who || dev !== m.dev) {
          for (const other of [...members.values()]) if (other !== m && other.who === who && other.dev === dev) forget(other); // came back
          Object.assign(m, { who, dev, kind: KINDS[v.kind] ? v.kind : "" }); m.prefs = prefs(who); setPref(m, {});
        }
        m.share = typeof v.share === "string" && v.share.length < 200 ? v.share : who;
        Object.assign(m, { name: String(v.name || "").slice(0, 32), face: /^[0-9a-f]{32}$/.test(v.face) ? v.face : "", handle: /^[a-z0-9._]{3,20}$/.test(v.handle) ? v.handle : "", mic: !!v.mic, deaf: !!v.deaf, cam: !!v.cam, sharing: !!v.sharing });
        if (!me.call && ["روم", "Room", "سيرفر", "Server"].includes(me.room) && typeof v.room === "string" && v.room.trim()) roomName(v.room.trim().slice(0, 32));
        syncTiles(); renderMembers();
      } else if (v.k === "bye") forget(m);
      else await call(m, v).catch((e) => console.warn("call", e));
    }
  }

  // ---- Voice and camera ----
  function hang(m) {
    if (m.bridge) invoke("bridge_close", { key: m.id });
    m.pc?.close(); m.source?.disconnect(); m.gain?.disconnect(); m.player?.remove();
    Object.assign(m, { pc: null, source: null, gain: null, meter: null, player: null, picture: null, wire: null, ping: undefined, between: null, bridge: false, up: false, waiting: [], level: 0 });
  }
  function connection(m, n) {
    hang(m); m.n = n; m.since = Date.now();
    const pc = m.pc = new RTCPeerConnection({ iceServers: STUN, bundlePolicy: "max-bundle" });
    // Small news that is not worth a trip through the server.
    m.wire = pc.createDataChannel("news", { negotiated: true, id: 0 });
    m.wire.onmessage = ({ data }) => { const p = Number(data); m.ping = data !== "" && p >= 0 && p < 100000 ? Math.round(p) : null; showPing(m); };
    pc.onicecandidate = (e) => e.candidate && say(m.id, { k: "ice", n, c: e.candidate.toJSON() });
    pc.onconnectionstatechange = () => {
      if (m.pc !== pc) return;
      m.up = pc.connectionState === "connected"; m.since = Date.now(); renderMembers();
    };
    pc.ontrack = ({ track }) => {
      const stream = new MediaStream([track]);
      if (track.kind === "video") { m.picture = stream; return syncTiles(); }
      // A muted player keeps the stream running; the audible path has a volume that can also go above 100%.
      m.player = Object.assign(new Audio(), { muted: true, srcObject: stream }); m.player.play().catch(() => {});
      m.source = sound.createMediaStreamSource(stream); m.gain = sound.createGain(); m.meter = meter(m.source);
      m.gain.gain.value = quiet(m) ? 0 : m.prefs.voice / 100;
      m.source.connect(m.gain).connect(out);
    };
    return pc;
  }
  function meter(source) { const a = sound.createAnalyser(); a.fftSize = 512; source.connect(a); return a; }
  function loud(a) {
    if (!a) return false; const d = new Float32Array(a.fftSize); a.getFloatTimeDomainData(d);
    return Math.sqrt(d.reduce((s, x) => s + x * x, 0) / d.length) > 0.012;
  }
  async function outgoing(m) {
    const [voice, video] = m.pc.getTransceivers(); m.voice = voice.sender; m.video = video.sender;
    await m.voice.replaceTrack(spoken()); await m.video.replaceTrack(cam);
    for (const [s, limits] of [[m.voice, { maxBitrate: 64000, priority: "high", networkPriority: "high" }], [m.video, { maxBitrate: Math.max(120000, 2100000 / Math.max(3, members.size)), maxFramerate: 30 }]]) {
      const p = s.getParameters(); if (!p.encodings?.length) continue;
      Object.assign(p.encodings[0], limits); await s.setParameters(p).catch(() => {});
    }
  }
  async function dial(m) {
    const n = m.n + 1, pc = connection(m, n);
    pc.addTransceiver("audio", { direction: "sendrecv" }); pc.addTransceiver("video", { direction: "sendrecv" });
    await pc.setLocalDescription(); if (m.pc !== pc) return;
    say(m.id, { k: "sdp", n, sdp: pc.localDescription.toJSON() });
  }
  async function call(m, v) {
    if (v.k === "sdp" && v.sdp?.type === "offer") {
      const pc = connection(m, v.n);
      await pc.setRemoteDescription(v.sdp);
      for (const t of pc.getTransceivers()) t.direction = "sendrecv";
      await outgoing(m); await pc.setLocalDescription();
      say(m.id, { k: "sdp", n: v.n, sdp: pc.localDescription.toJSON() }); await flush(m);
    } else if (!m.pc || v.n !== m.n) return;
    else if (v.k === "sdp") { await m.pc.setRemoteDescription(v.sdp); await outgoing(m); await flush(m); }
    else if (v.k === "ice") await candidate(m, v.c);
    else if (v.k === "bridge") await bridge(m, String(v.id), false);
  }
  async function candidate(m, c) { if (m.pc.remoteDescription) await m.pc.addIceCandidate(c); else m.waiting.push(c); }
  async function flush(m) { for (const c of m.waiting.splice(0)) await m.pc.addIceCandidate(c).catch(() => {}); }
  // No direct path: a local address stands for the other computer, and the engine carries the packets around.
  async function bridge(m, id, first) {
    m.bridge = true; const pc = m.pc;
    const [, ip, port] = (await invoke("bridge_open", { key: m.id, id, first })).match(/^(.*):(\d+)$/);
    if (m.pc === pc) await candidate(m, { candidate: `candidate:1 1 udp 1 ${ip} ${port} typ host`, sdpMid: "0", sdpMLineIndex: 0 });
  }
  const watchdog = (m) => {
    const age = Date.now() - m.since;
    if (m.leaving && (!m.up || Date.now() - m.leaving > 60000) && Date.now() - m.leaving > 4000) return forget(m);
    if (me.id < m.id || m.up) return;
    const state = m.pc?.connectionState;
    if (!m.pc || state === "failed" || age > (state === "disconnected" ? 5000 : 20000)) return void dial(m).catch(console.warn);
    if (age > 4000 && !m.bridge && m.pc.remoteDescription) {
      const id = [...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, "0")).join("");
      say(m.id, { k: "bridge", n: m.n, id }); bridge(m, id, true).catch(console.warn);
    }
  };

  const trouble = (e, what) => toast(T(e.name === "NotFoundError" ? "devNone" : e.name === "NotAllowedError" ? "devBlocked" : "devBusy", T(what)));
  const from = (key) => (stored(key) ? { deviceId: { exact: stored(key) } } : {});
  // A chosen device that was unplugged falls back to the default one.
  const CAMERA = { width: { ideal: 960 }, height: { ideal: 540 }, frameRate: { ideal: 30 } };
  async function openDevice(kind, key, options) {
    try { return (await navigator.mediaDevices.getUserMedia({ [kind]: { ...options, ...from(key) } })).getTracks()[0]; }
    catch (e) { if (e.name !== "OverconstrainedError") throw e; return (await navigator.mediaDevices.getUserMedia({ [kind]: options })).getTracks()[0]; }
  }
  async function openMic() {
    const t = await openDevice("audio", "mic", micOptions());
    if (!me) return t.stop();
    mic?.stop(); mic = t; t.enabled = me.mic;
    t.onended = () => { if (mic === t && me) openMic().catch(() => { mic = null; me.mic = false; changed(); toast(T("micGone")); }); };
    boost?.close(); boost = null; for (const m of members.values()) m.voice?.replaceTrack(t).catch(() => {}); await shape();
  }
  let camTurn = 0; // pressing again while a slow camera still opens gives it up
  async function openCam() {
    const here = me, turn = ++camTurn, began = performance.now(), t = await openDevice("video", "cam", CAMERA);
    if (me !== here || turn !== camTurn) { t.stop(); return false; }
    invoke("camera_took", { ms: Math.round(performance.now() - began) });
    cam?.stop(); cam = t; t.onended = () => { if (cam === t && me) { stopCam(); toast(T("camGone")); } };
    for (const m of members.values()) m.video?.replaceTrack(t).catch(() => {});
    return true;
  }
  function stopCam() { camTurn++; cam?.stop(); cam = null; me.cam = false; for (const m of members.values()) m.video?.replaceTrack(null).catch(() => {}); changed(); }
  function changed() { tellAll(); showCard(); renderBar(); syncTiles(); renderMembers(); }
  $("micButton").onclick = async () => {
    if (!me.mic && silenced(me)) return toast(T("silencedYou"));
    const auto = autoMic; autoMic = false;
    me.mic = !me.mic; if (me.mic && me.deaf) { me.deaf = me.micWas = false; loudness(); } // who speaks also hears
    const wanted = me.mic;
    if (mic) mic.enabled = me.mic;
    else if (me.mic) { $("micButton").disabled = true; try { await openMic(); } catch (e) { if (me) me.mic = false; trouble(e, "aMic"); } $("micButton").disabled = false; }
    if (me && !auto && me.mic === wanted) snd?.play(wanted ? "micOn" : "micOff"); // my own click, once the mic really changed; not the one at entering
    if (me) changed();
  };
  $("camButton").onclick = async () => {
    if (me.cam) { snd?.play("uncam"); return stopCam(); }
    if (me.opening) { camTurn++; me.opening = false; return changed(); }
    const here = me; me.opening = true; renderBar(); renderMembers(); let mine = true;
    try { mine = await openCam(); if (mine) me.cam = true; } catch (e) { mine = me === here && me.opening; if (mine) trouble(e, "aCam"); }
    if (mine && me === here) { me.opening = false; if (me.cam) snd?.play("cam"); changed(); } // my own camera, as the others hear it too
  };

  // ---- Ping: everyone measures their own line and tells the others, so all see the same number for one person ----
  function showPing(m) {
    const el = m.card?.ping, show = stored("ping"); if (!el) return;
    el.hidden = m.ping === undefined || show === "none" || (show === "mine" && m !== me);
    el.textContent = m.ping == null ? T("noPing") : `${m.ping} ms`; el.dir = m.ping == null ? "auto" : "ltr";
    el.dataset.level = m.ping == null || m.ping >= 150 ? "bad" : m.ping >= 80 ? "fair" : "good";
    el.title = m === me ? T("pingMine") : m.between ? T("pingBetween", T("pingTheirs"), m.between) : T("pingTheirs");
  }
  let pinging = false;
  setInterval(async () => {
    if (!me || pinging) return;
    pinging = true;
    try {
      const mine = await invoke("line_ping"); if (!me) return;
      me.ping = mine; showPing(me);
      for (const m of [...members.values()]) {
        if (m.wire?.readyState === "open") m.wire.send(mine ?? "");
        if (!m.up) { showPing(m); continue; }
        for (const s of (await m.pc.getStats()).values()) if (s.type === "candidate-pair" && s.nominated && s.currentRoundTripTime) m.between = Math.round(s.currentRoundTripTime * 1000);
        showPing(m);
      }
    } catch (e) { console.warn("ping", e); } finally { pinging = false; }
  }, 3000);

  // ---- Sharing ----
  let mineHidden = false; // one's own share is shown too, unless one hides it
  $("shareButton").onclick = async () => {
    if (!me.sharing) return pick(true, (label, share) => { if (me) { Object.assign(me, { sharing: true, shares: label, share }); mineHidden = false; statsOld = {}; shareStart = performance.now(); lastViewers = null; snd?.play("share"); changed(); } });
    me.sharing = false; shareStart = 0; lastViewers = null; snd?.play("unshare"); changed(); await engine("host_stop");
  };
  function shareEnded(message) { if (me?.sharing) { me.sharing = false; shareStart = 0; lastViewers = null; changed(); toast(message); engine("host_stop"); } }

  // ---- Pictures: the screens fill the middle ----
  const picture = (m) => (m === me ? cam && (me.view?.getTracks()[0] === cam ? me.view : (me.view = new MediaStream([cam]))) : m.cam ? m.picture : null);
  function syncTiles() {
    if (!me) return;
    const wanted = new Map();
    for (const m of members.values()) if (m.sharing && m.who && !closed.has(place(m))) wanted.set("share" + m.id, m);
    if (me.sharing && !mineHidden) wanted.set("mine", me);
    for (const m of [me, ...members.values()]) if (above(m) && picture(m)) wanted.set("cam" + m.id, m);
    for (const [key, t] of tiles) if (!wanted.has(key)) {
      tiles.delete(key); t.el.remove(); if (focused === key) { if (solo) alone(); focused = null; } if (hovered === t) hovered = null;
      if (menu.m === t.m && menu.share === t.share) closeMenu();
      if (t.number) engine("tile_close", { id: t.number });
    }
    for (const [key, m] of wanted) {
      let t = tiles.get(key);
      if (!t) {
        const share = key === "mine" ? "mine" : key.startsWith("share");
        t = { key, m, share, name: make("b"), info: make("span", { dir: "ltr" }), pic: make("div", { className: "pic" }) };
        t.wide = make("button", { onclick: () => alone(key) });
        t.label = make("div", { className: "label" }, make("div", {}, t.name, t.info), make("div", {}, t.wide, dots((x, y) => openMenu(m, share, x, y))));
        t.el = make("div", { className: "tile" }, t.pic, t.label);
        t.pic.onclick = () => { if (!solo) toggleFocus(key); }; t.pic.ondblclick = () => alone(key); t.el.onmousemove = (e) => { if (e.moved) hover(t); };
        t.el.oncontextmenu = (e) => { e.preventDefault(); openMenu(m, share, e.clientX, e.clientY); };
        $("grid").append(t.el); tiles.set(key, t);
        if (share === "mine") {
          t.number = ++numbers; t.el.classList.add("mine"); t.state = "mineOn";
          engine("own_tile", { id: t.number }).then(() => { t.live = true; t.el.classList.add("shown"); layout(); }, () => { t.state = "mineNoView"; syncTiles(); });
        } else if (share) {
          t.number = ++numbers; t.state = SHARE.connecting;
          engine("tile_open", { id: t.number, code: m.share || m.who, volume: shareLevel(m), fast: quick(m) }).catch(() => { t.state = "sHere"; syncTiles(); });
        } else { t.video = make("video", { muted: true, autoplay: true, playsInline: true, className: m === me ? "mirror" : "" }); t.pic.append(t.video); }
      }
      t.name.textContent = t.share === "mine" ? T("myShare", me.shares) : m === me ? T("you") : t.share ? T("theirShare", called(m.name)) : called(m.name);
      t.el.classList.toggle("shown", !!t.live); if (t.number) t.pic.textContent = t.live && t.share !== "mine" ? "" : T(t.state);
      play(t.video, picture(m));
    }
    const back = [...members.values()].filter((m) => m.sharing && closed.has(place(m))).map((m) => make("button", { onclick: () => setClosed(m, false) }, icon("eye"), make("span", { textContent: T("backShare", called(m.name)) })));
    if (me.sharing && mineHidden) back.push(make("button", { onclick: () => { mineHidden = false; syncTiles(); } }, icon("eye"), make("span", { textContent: T("backMine") })));
    $("closed").replaceChildren(...back); $("closed").hidden = !back.length;
    document.body.classList.toggle("noPictures", !tiles.size); floating(); renderMembers(); layout();
  }
  function play(video, stream) { if (video && video.srcObject !== stream) { video.classList.toggle("blank", !!stream); video.onloadeddata = () => video.classList.remove("blank"); video.srcObject = stream; if (stream) video.play().catch(() => {}); } }
  // One picture on the whole screen, with nothing around it.
  let solo = false, wasFull = false; const AWAY = ["quietBars", "awaySide", "awayPeople"];
  async function alone(key) {
    closeMenu(); instant = true;
    if (solo) { solo = false; focused = null; document.body.classList.remove("solo"); if (!wasFull) await fullscreen(false); }
    else if (tiles.has(key)) { solo = true; wasFull = isFull(); focused = key; document.body.classList.add("solo"); await fullscreen(true); }
    if (me) { hover(null); instant = true; layout(); }
  }
  function toggleFocus(key) { closeMenu(); if (solo) return alone(); focused = focused === key ? null : key; renderMembers(); layout(); }

  // Name and options appear over a picture while the mouse is on it.
  let hovered = null, unhover = null, placed = "";
  function hover(t) {
    clearTimeout(unhover);
    if (hovered !== t) { hovered?.el.classList.remove("hover"); hovered = t; t?.el.classList.add("hover"); layout(); }
    if (t) unhover = setTimeout(() => (t.label.matches(":hover") || menu.m === t.m ? hover(t) : hover(null)), finger.matches ? 3200 : 1800);
  }
  // As many columns as give every picture the most room.
  function fit(n, W, H, gap, extra = 0) {
    let best = { w: 0, c: 1 };
    for (let c = 1; c <= n; c++) { const r = Math.ceil(n / c), w = Math.min((W - gap * (c - 1)) / c, ((H - gap * (r - 1)) / r - extra) * 16 / 9); if (w > best.w) best = { w: Math.floor(w), c }; }
    return best;
  }
  // Pictures glide to their new places. While the window itself changes size they simply follow it.
  const narrow = matchMedia("(max-width:860px)"), GLIDE = 240, still = matchMedia("(prefers-reduced-motion:reduce)"); let instant = false, moving = 0, followUntil = 0;
  function layout() {
    if (!me) return;
    if (!tiles.size) { const b = $("people"), n = members.size + 1, f = fit(n, b.clientWidth - 40, b.clientHeight - 40, 16, 34); b.style.setProperty("--w", Math.max(120, Math.min(f.w, n === 1 ? 420 : 520)) + "px"); }
    else $("people").style.removeProperty("--w");
    const list = [...tiles.values()].filter((t) => !focused || t.key === focused), box = $("grid"), W = box.clientWidth, H = box.clientHeight, gap = 10, n = list.length, best = fit(n, W, H, gap), now = performance.now();
    // Alone it may use everything: the picture itself keeps its shape inside.
    const w = n === 1 ? W : best.w, h = n === 1 ? H : Math.floor(w * 9 / 16), rows = Math.ceil(n / best.c), top = (H - rows * h - gap * (rows - 1)) / 2;
    for (const t of tiles.values()) {
      const i = list.indexOf(t); t.el.hidden = i < 0; if (i < 0) { t.at = null; continue; }
      const row = Math.floor(i / best.c), inRow = Math.min(best.c, n - row * best.c), left = (W - inRow * w - gap * (inRow - 1)) / 2, to = [left + (i % best.c) * (w + gap), top + row * (h + gap), w, h];
      // A shared screen gets the shape of its own picture, so moving and resizing never stretches it.
      if (t.number) { const a = t.shape || 16 / 9, fw = Math.min(w, h * a), fh = fw / a; to.splice(0, 4, to[0] + (w - fw) / 2, to[1] + (h - fh) / 2, fw, fh); }
      if (String(t.to) === String(to) && t.at) continue;
      t.to = to; t.start = now; t.from = t.at || [to[0] + to[2] * 0.04, to[1] + to[3] * 0.04, to[2] * 0.92, to[3] * 0.92];
      if (instant || still.matches || document.body.classList.contains("resting")) { t.from = to; t.start = 0; }
      t.wide.textContent = "";
    }
    instant = false; for (const t of tiles.values()) t.wide.textContent = T(solo ? "soloExit" : "full");
    step();
  }
  function step() {
    cancelAnimationFrame(moving); if (!me) return;
    const now = performance.now(), o = $("grid").getBoundingClientRect(), d = devicePixelRatio, places = [], bare = solo || document.body.classList.contains("quietBars");
    let more = now < followUntil;
    const pixels = (r, round) => [r.left, r.top, r.width, r.height, round].map((v) => Math.round(v * d));
    for (const t of tiles.values()) {
      if (t.el.hidden || !t.to) continue;
      const p = Math.min(1, (now - t.start) / GLIDE), e = 1 - (1 - p) ** 3; t.at = t.to.map((v, i) => t.from[i] + (v - t.from[i]) * e); if (p < 1) more = true;
      const [x, y, w, h] = t.at; Object.assign(t.el.style, { left: x + "px", top: y + "px", width: w + "px", height: h + "px" });
      if (t.number && t.live && !written()) places.push([t.number, pixels({ left: o.left + x, top: o.top + y, width: w, height: h }, bare ? 0 : 14)]);
    }
    // Pictures lie above the page, so whatever belongs on top of them is cut out.
    const on = (e, round) => pixels(e.getBoundingClientRect(), round);
    const holes = written() ? [] : [...(narrow.matches && !document.body.classList.contains("noSide") ? [on($("side"), 0)] : []), ...(hovered && !hovered.el.hidden ? [...hovered.label.children].map((e) => on(e, 9)) : []), ...(menu.m ? [on($("menu"), 16)] : []), ...($("ring").hidden ? [] : [on($("ring"), 18)]), ...(getComputedStyle($("toast")).visibility === "visible" ? [on($("toast"), 14)] : [])];
    const quiet = bare && !hovered && !menu.m && $("ring").hidden;
    const key = JSON.stringify([places, holes, quiet, [...tiles.values()].map((t) => t.number)]);
    if (key !== placed) { placed = key; send({ places, holes, quiet }); }
    if (more) moving = requestAnimationFrame(step);
  }
  // Only the newest arrangement matters: while one is under way, the ones in between are skipped.
  let sending = false, next = null;
  async function send(v) { if (sending) { next = v; return; } sending = true; try { await invoke("tile_layout", v); } finally { sending = false; if (next) { const n = next; next = null; send(n); } } }
  // Something over the pictures is moving: keep its hole under it.
  // The timer is for a page that draws no frames just then: the last place still counts.
  let settle = 0; function follow(ms = 320) { followUntil = Math.max(followUntil, performance.now() + ms); step(); clearTimeout(settle); settle = setTimeout(() => { if (me) step(); }, ms + 30); }
  let unfold = () => {}, covered = false; const written = () => covered || (!!chat.at() && overlay.matches && !solo); let calm = false; // calm: the room changed at once, so the pictures glide after it
  new ResizeObserver(() => { if (!calm) instant = true; calm = false; layout(); }).observe($("grid")); new ResizeObserver(() => { if (me) layout(); }).observe($("people"));
  // A window over the page hides the pictures; they return once it has gone away.
  new MutationObserver(() => { const open = !!document.querySelector("dialog[open]"); if (menu.m && $("menu").closest("dialog:not([open])")) closeMenu(); if (open) { covered = true; layout(); } else if (covered) setTimeout(() => { covered = !!document.querySelector("dialog[open]"); layout(); }, 170); }).observe(document.body, { subtree: true, attributes: true, attributeFilter: ["open"] });
  new MutationObserver(() => follow()).observe($("toast"), { attributes: true, attributeFilter: ["class"] });

  function tileEvent({ id, e, v }) {
    const t = byNumber(id); if (!t) return;
    if (e === "view-state") { t.live = v === "live"; t.state = SHARE[v] || t.state; placed = ""; syncTiles(); }
    if (e === "view-fatal") { t.live = false; t.state = v === 4008 ? "sFull" : "sFatal"; syncTiles(); }
    if (e === "view-error") toast(T("noDecode"));
  }
  const byNumber = (n) => [...tiles.values()].find((t) => t.number === n);
  const shaped = (n, shape) => { const t = byNumber(n); if (t && t.shape !== shape) { const first = !t.shape; t.shape = shape; if (first) instant = true; layout(); } };
  const clicked = (n) => { unfold(); if (menu.m) return closeMenu(); const t = byNumber(n); if (t && !solo) toggleFocus(t.key); };
  const doubled = (n) => { const t = byNumber(n); if (t) alone(t.key); };
  const moved = ([n, x, y]) => { const t = byNumber(n); if (!t) return; hover(t); if (x === undefined) return wake(); const r = t.el.getBoundingClientRect(); wake(r.left + x / devicePixelRatio, r.top + y / devicePixelRatio); };
  const menuOn = ([n, x, y]) => { const t = byNumber(n); if (!t) return; const r = t.el.getBoundingClientRect(); openMenu(t.m, t.share, r.left + x / devicePixelRatio, r.top + y / devicePixelRatio); };

  // ---- People: small below the screens, or large when nobody shares ----
  const dots = (open) => { const b = make("button", { className: "dots", title: T("options"), onclick: (e) => { e.stopPropagation(); const r = e.currentTarget.getBoundingClientRect(); open(r.left, r.bottom + 4); } }, icon("dots")); b.setAttribute("aria-label", T("options")); return b; };
  function renderMembers() {
    if (!me) return;
    for (const m of [me, ...members.values()]) {
      if (!m.card) {
        const c = m.card = { face: make("span"), name: make("b"), note: make("small"), video: make("video", { muted: true, autoplay: true, playsInline: true, className: m === me ? "mirror" : "" }) };
        c.ping = make("span", { className: "ping", hidden: true });
        c.back = make("button", { className: "primary", onclick: (e) => { e.stopPropagation(); if (m !== me) return setClosed(m, false); mineHidden = false; syncTiles(); } });
        c.el = make("li", { className: "person" }, make("div", { className: "box" }, c.face, c.video, c.ping, c.back, dots((x, y) => openMenu(m, false, x, y))), make("div", { className: "who" }, c.name, c.note));
        onHold(c.el, (x, y) => openMenu(m, false, x, y));
        $("people").append(c.el);
      }
      const c = m.card, stream = picture(m), name = called(m.name);
      c.el.dataset.id = m.id; dress(c.face, m.name, m.face, me.code); c.name.replaceChildren(m === me || own(m) ? `${name} (${T("you")})` : name, ...(m.kind && sameAs(m) > 1 ? [where(m.kind)] : [])); c.back.textContent = T(m === me ? "seeMine" : "seeShare");
      // The picture stays clean: only the name shows, and the rest when the mouse rests on it.
      const joining = m !== me && !m.up; c.note.textContent = joining ? T("connecting") : ""; c.note.hidden = !joining;
      c.el.title = [m.handle && "@" + m.handle, { owner: T("owner"), admin: T("admin") }[rank(m.pid)], T(m.mic ? "micIsOn" : "micIsOff"), m.deaf && T("deafened"), silenced(m) && T("silenced"), m !== me && m.prefs.mute && T("muted"), m.sharing && (m === me ? T("youShare", me.shares) : T(closed.has(place(m)) ? "shareClosed" : "sharing"))].filter(Boolean).join(" · ");
      // A camera that is up among the screens is not shown twice.
      c.back.hidden = !(m.sharing && (m === me ? mineHidden : closed.has(place(m)))); const seen = !stream || (tiles.has("cam" + m.id) && (!focused || focused === "cam" + m.id)); c.video.hidden = seen; play(c.video, seen ? null : stream); c.el.classList.toggle("opening", m === me && !!me.opening);
    }
    soundScan();
    renderRooms(); if (!tiles.size) layout();
    if (menu.m) renderMenu();
  }
  // The sounds of other people: a new face, someone leaving, their mic, their share, their camera. Nothing in the first
  // moments after entering a room (so a full room does not burst), and nothing while deafened.
  function soundScan() {
    if (!snd || !me) return;
    const quiet = performance.now() - enteredAt < 4000, deaf = me.deaf, seen = new Set();
    for (const m of members.values()) {
      if (!m.who) continue;
      const k = place(m); seen.add(k);
      const cur = { mic: m.mic, cam: m.cam, sharing: m.sharing }, prev = snap.get(k); snap.set(k, cur);
      if (quiet || deaf) continue;
      if (!prev) { if (m.later) snd.play("join"); continue; }
      if (cur.mic !== prev.mic) snd.play(cur.mic ? "theirMicOn" : "theirMicOff");
      if (cur.sharing !== prev.sharing) snd.play(cur.sharing ? "share" : "unshare");
      if (cur.cam !== prev.cam) snd.play(cur.cam ? "cam" : "uncam");
    }
    for (const k of [...snap.keys()]) if (!seen.has(k)) { snap.delete(k); if (!quiet && !deaf) snd.play("leave"); }
  }
  function renderBar() {
    if (!me) return;
    for (const [id, on, yes, no, y, n, warn] of [["micButton", me.mic, "mic", "micOff", "micOn", "micOff", true], ["camButton", me.cam || !!me.opening, "cam", "camOff", me.opening ? "camOpening" : "camOn", "camOff"], ["shareButton", me.sharing, "screenOff", "screen", "shareOn", "shareOff"]]) {
      const b = $(id), text = T(on ? y : n); if (b.dataset.now === text) continue;
      const again = !!b.dataset.now; b.dataset.now = text; b.replaceChildren(icon(on ? yes : no), make("span", { textContent: text }));
      b.classList.toggle("on", on); b.classList.toggle("off", !on && !!warn); b.setAttribute("aria-pressed", String(on)); b.classList.remove("swap"); if (again) { void b.offsetWidth; b.classList.add("swap"); }
    }
    $("camButton").classList.toggle("opening", !!me.opening);
    if (!me.deaf && $("toast").textContent === T("deafenedYou")) $("toast").classList.remove("show"); // no longer true
    if (!me.sharing) $("shareInfo").textContent = "";
    $("deafButton").replaceChildren(icon(me.deaf ? "earsOff" : "ears")); $("deafButton").classList.toggle("off", me.deaf); $("deafButton").setAttribute("aria-pressed", String(me.deaf)); $("deafButton").title = T(me.deaf ? "undeafen" : "deafen");
  }

  // ---- Options of one person or one screen: right click, or the three dots ----
  function openMenu(m, share, x, y) { Object.assign(menu, { m, share, x, y }); renderMenu(true); }
  let ask = () => {};
  // The same menu for things outside a room: [icon, words, what to do, whether it is a loss]
  function actions(title, list, x, y) { openMenu({ saved: { name: title }, list }, false, x, y); }
  function closeMenu() { if (!menu.m) return; menu.m = null; endPreview(); $("menu").hidden = true; step(); }
  function renderMenu(fresh) {
    const { m } = menu, el = $("menu"); if (!m || (!fresh && (m.saved || el.querySelector("input:active")))) return;
    const p = m.prefs, saved = m.saved, watching = tiles.has("share" + m.id), key = menu.share === "mine" ? "mine" : (menu.share ? "share" : "cam") + m.id;
    const act = (pic, text, fn, bad) => make("button", { className: "act" + (bad ? " bad" : ""), onclick: () => { closeMenu(); fn(); } }, icon(pic), make("span", { textContent: text }));
    const level = (title, value, muted, volume, mute) => {
      const percent = make("span", { textContent: value + "%" }), s = make("input", { type: "range", min: 0, max: 200, step: 5, value });
      s.setAttribute("aria-label", title); s.oninput = () => { percent.textContent = s.value + "%"; volume(+s.value); };
      return make("div", { className: "level" }, make("div", {}, make("span", { textContent: title }), percent), make("div", {}, s, make("button", { textContent: T(muted ? "unmute" : "mute"), className: muted ? "danger" : "", onclick: mute })));
    };
    if (m.panel) return panel(el, m, fresh, act, level);
    const items = [make("b", { textContent: saved ? saved.name : menu.share === "mine" ? T("myShare", me.shares) : menu.share ? T("theirShare", called(m.name)) : called(m.name) })];
    if (m.list) for (const [pic, text, fn, bad] of m.list) items.push(act(pic, text, fn, bad));
    else if (saved) {
      if (saved.code !== me?.code && !outside.get(saved.code)?.banned) items.push(act("door", T("join"), () => enterPlace(saved, bestPlace(saved.code).id)));
      items.push(act("copy", T("copyCode"), () => copyRoom(saved.code)));
      if (saved.code === me?.code && rank(me.pid)) items.push(act("shield", T("manage"), () => $("manageButton").click()));
      if (mayArrange(saved.code)) items.push(act("plus", T("addPlace"), () => addPlace(saved.code)), ...(outside.get(saved.code)?.chats ? [act("hash", T("addChat"), () => addPlace(saved.code, true))] : []), act("photo", T("changeIcon"), () => pickIcon(saved.code)), ...(iconOf(saved.code) ? [act("eyeOff", T("dropIcon"), () => setIcon(saved.code, ""))] : []));
      items.push(act("pen", T("renameHere"), () => askName(T("renameTitle"), saved.name, async (name) => { await invoke("room_rename", { code: saved.code, name }); if (me?.code === saved.code) { me.room = name; titled(); } home(); })));
      if (settings().face) { const hidden = settings().hidden.includes(saved.code); items.push(act(hidden ? "eye" : "eyeOff", T(hidden ? "showFace" : "hideFace"), async () => { await invoke("room_face", { code: saved.code, show: hidden }); await home(); if (me?.code === saved.code) showCard(); })); }
      if (saved.code !== me?.code) items.push(act("bin", T("forget"), async () => { await invoke("room_forget", { code: saved.code }); outside.delete(saved.code); chat.forget(saved.code); home(); }, true));
    } else if (menu.share === "mine") {
      items.push(act("eyeOff", T("hideMine"), () => { mineHidden = true; syncTiles(); }), act("screenOff", T("shareOn"), () => $("shareButton").click()));
    } else if (m === me) {
      items.push(act(me.mic ? "micOff" : "mic", T(me.mic ? "micOn" : "micOff"), () => $("micButton").click()), act(me.cam ? "camOff" : "cam", T(me.cam ? "camOn" : "camOff"), () => $("camButton").click()), act(me.deaf ? "ears" : "earsOff", T(me.deaf ? "undeafen" : "deafen"), deafen), ...(placesOf(me.code).length > 1 ? [act("sound", T("carry"), () => carry(me.code, me.at, me, menu.x, menu.y))] : []), act("gear", T("devices"), () => openVoice()));
    } else {
      if (!menu.share) items.push(level(T("hisVoice"), p.voice, p.mute, (v) => setPref(m, { voice: v }), () => { setPref(m, { mute: !p.mute }); renderMembers(); }));
      if (watching) {
        items.push(level(T("hisSound"), p.share, p.shareMute, (v) => setPref(m, { share: v }), () => setPref(m, { shareMute: !p.shareMute })));
        const mode = (text, fast) => { const b = make("button", { textContent: text, onclick: () => setMode(m, fast) }); b.setAttribute("aria-pressed", String(quick(m) === fast)); return b; };
        items.push(make("div", { className: "seg modes" }, mode(T("fast"), true), mode(T("sharp"), false)));
      }
      if (m.sharing) items.push(act(watching ? "eyeOff" : "eye", T(watching ? "closeShare" : "seeShare"), () => setClosed(m, watching)));
      if (watching && [...tiles.values()].filter((t) => t.share).length > 1) items.push(act("screen", T("onlyThis"), () => { for (const o of members.values()) if (o !== m && o.sharing) closed.add(place(o)); mineHidden = true; syncTiles(); }));
    }
    if (!saved && !menu.share) items.splice(1, 0, act("user", T("profile"), () => folk.profile({ name: m.name, face: m.face, handle: m.handle, pid: m.pid, code: me.code, self: m === me || own(m) })));
    if (!saved && !menu.share && m !== me) {
      const friend = mate(null, m.handle); if (friend?.state === "friend") items.push(act("chat", T("writeHim"), () => folk.write({ mate: friend })));
      if (m.handle && settings().handle && m.handle !== settings().handle && !ask.knows(m.handle)) items.push(act("invite", T("addMate"), () => ask(m.handle)));
      if (rank(me.pid) === "owner" && m.pid) { const is = rank(m.pid) === "admin"; items.push(act("shield", T(is ? "dropAdmin" : "makeAdmin"), () => invoke("room_admin", { id: m.id, on: !is, name: m.name }))); }
      if (mayRemove(m) && m.pid) { const off = silenced(m); items.push(act(off ? "mic" : "micOff", T(off ? "unsilence" : "silence"), () => invoke("room_mute", { id: m.id, pid: m.pid, on: !off, name: m.name }))); }
      if (mayRemove(m) && placesOf(me.code).length > 1) items.push(act("sound", T("carry"), () => carry(me.code, me.at, m, menu.x, menu.y)));
      if (mayRemove(m)) items.push(act("leave", T("kick"), () => invoke("room_remove", { id: m.id, ban: false, name: m.name })), act("ban", T("ban"), () => ban(m), true));
    }
    if (!saved && picture(m) && !menu.share) items.push(act("cam", T(above(m) ? "smallCam" : "bigCam"), () => { m.large = !above(m); syncTiles(); }));
    if (tiles.has(key)) items.push(act(solo ? "unfull" : "full", T(solo ? "unfull" : "full"), () => alone(key)));
    if (tiles.has(key) && !solo) items.push(act(focused === key ? "unfull" : "screen", T(focused === key ? "unfocus" : "focus"), () => toggleFocus(key)));
    put(el, items, fresh);
  }
  function put(el, items, fresh) {
    const to = [...document.querySelectorAll("dialog[open]")].pop() || document.body; if (el.parentElement !== to) to.append(el); // over a window it has to lie in that window
    el.replaceChildren(...items); el.hidden = false;
    const w = el.offsetWidth, h = el.offsetHeight;
    el.style.left = Math.max(8, Math.min(menu.x, innerWidth - w - 8)) + "px"; el.style.top = Math.max(8, Math.min(menu.m?.above ? menu.y - h : menu.y, innerHeight - h - 8)) + "px";
    if (fresh) { el.style.setProperty("--ox", menu.x - el.offsetLeft + "px"); el.style.setProperty("--oy", menu.y - el.offsetTop + "px"); el.classList.remove("fresh"); void el.offsetWidth; el.classList.add("fresh"); el.scrollTop = 0; follow(220); } else step();
  }
  // ---- Beside the microphone and the camera: devices, volumes, a look at oneself ----
  let shown = null; // the camera, opened only to look at it
  function endPreview() { if (shown && shown !== cam) shown.stop(); shown = null; }
  const DEVICES = { mic: ["audioinput", "inDevice"], speaker: ["audiooutput", "outDevice"], cam: ["videoinput", "camDevice"] };
  async function openPanel(what, button) {
    if (menu.m?.panel === what) return closeMenu();
    const all = await navigator.mediaDevices.enumerateDevices(), r = button.getBoundingClientRect(); if (!me) return;
    openMenu({ saved: {}, panel: what, above: true, all }, false, document.documentElement.dir === "rtl" ? r.right - 270 : r.left - 60, r.top - 12);
  }
  // Holding a finger on the button, or the right mouse button, opens the same.
  onHold($("micButton"), () => { openPanel("mic", $("micButton")); }); onHold($("camButton"), () => { openPanel("cam", $("camButton")); });
  $("micMore").onclick = (e) => openPanel("mic", e.currentTarget); $("camMore").onclick = (e) => openPanel("cam", e.currentTarget); $("deafButton").onclick = deafen;
  function panel(el, m, fresh, act, level) {
    const real = (key) => m.all.filter((d) => d.kind === DEVICES[key][0] && d.deviceId && !["default", "communications"].includes(d.deviceId));
    const stay = (pic, text, fn) => make("button", { className: "act", onclick: fn }, icon(pic), make("span", { textContent: text }));
    const again = () => renderMenu(true), line = () => make("hr"), items = [];
    if (m.list) { // choosing a device
      const now = real(m.list).some((d) => d.deviceId === stored(m.list)) ? stored(m.list) : "", key = m.list;
      items.push(stay("back", T(DEVICES[key][1]), () => { m.list = null; again(); }), line());
      for (const [id, label] of [["", T("winDefault")], ...real(key).map((d) => [d.deviceId, d.label || T("noLabel")])]) { const b = stay("check", label, async () => { m.list = null; await use[key](id); if (menu.m === m) again(); }); b.setAttribute("aria-checked", String(id === now)); b.role = "menuitemradio"; items.push(b); }
      return put(el, items, fresh);
    }
    const device = (key) => { const d = real(key).find((d) => d.deviceId === stored(key)), usual = m.all.find((d) => d.kind === DEVICES[key][0] && d.deviceId === "default")?.label.replace(/^[^-]*- /, ""), b = make("button", { className: "act device", onclick: () => { m.list = key; again(); } }, make("span", { className: "two" }, make("b", { textContent: T(DEVICES[key][1]) }), make("small", { textContent: d ? d.label : usual ? `${T("winDefault")} (${usual})` : T("winDefault") })), icon("next")); b.dataset.device = key; return b; };
    const volume = (id, title, key, then) => { const now = make("span", { textContent: volumeOf(key) + "%" }), s = make("input", { type: "range", id, min: 0, max: 200, step: 5, value: volumeOf(key) }); s.setAttribute("aria-label", title); s.oninput = () => { stored(key, s.value); now.textContent = s.value + "%"; then(); }; return make("div", { className: "level" }, make("div", {}, make("span", { textContent: title }), now), make("div", {}, s)); };
    if (m.panel === "mic") {
      const deaf = make("label", { className: "act switch" }, make("span", { textContent: T("deafen") }), make("input", { type: "checkbox", id: "deafSwitch", checked: me.deaf, onchange: deafen }));
      items.push(device("mic"), device("speaker"), line(), volume("inVolume", T("inVolume"), "inVolume", amplify), make("div", { className: "level" }, make("div", {}, make("span", { textContent: T("inLevel") })), make("div", { id: "micLevel", dir: "ltr" }, ...Array.from({ length: 22 }, () => make("i")))), volume("outVolume", T("outVolume"), "outVolume", loudness), line(), deaf, act("gear", T("voiceSettings"), () => openVoice()));
    } else {
      items.push(device("cam"));
      if (shown) { const v = make("video", { id: "camPreview", muted: true, autoplay: true, playsInline: true, className: "mirror", srcObject: new MediaStream([shown]) }); v.onloadeddata = () => step(); items.push(v); }
      items.push(line(), stay(shown ? "eyeOff" : "eye", T(shown ? "previewStop" : "preview"), async () => { if (shown) endPreview(); else await look(m); if (menu.m === m) again(); }), act("gear", T("videoSettings"), () => openVoice()));
    }
    put(el, items, fresh);
  }
  async function look(m) { try { const t = cam || (await openDevice("video", "cam", CAMERA)); if (menu.m === m) shown = t; else if (t !== cam) t.stop(); } catch (e) { trouble(e, "aCam"); } }
  setInterval(() => { const bars = $("micLevel"); if (!bars || $("menu").hidden) return; const a = me?.meter; let v = 0; if (a) { const d = new Float32Array(a.fftSize); a.getFloatTimeDomainData(d); v = Math.sqrt(d.reduce((s, x) => s + x * x, 0) / d.length); } const n = me?.mic && v > 0 ? Math.max(0, Math.min(22, Math.round((20 * Math.log10(v) + 55) / 2))) : 0; [...bars.children].forEach((b, i) => b.classList.toggle("on", i < n)); }, 60);
  addEventListener("mousedown", (e) => { if (menu.m && !holding.on && !$("menu").contains(e.target) && !e.target.closest(".dots,.chev")) closeMenu(); });

  // A phone stops a page's sound for a call or for another app, and does not always start it again by itself.
  const awake = () => { if (sound && !["running", "closed"].includes(sound.state)) sound.resume().catch(() => {}); };
  for (const e of ["pointerup", "keydown", "focus"]) addEventListener(e, awake, true); document.addEventListener("visibilitychange", awake);
  async function tick() {
    awake();
    if (!me) return;
    for (const m of [...members.values()]) watchdog(m);
    const all = await invoke("tile_status"), now = performance.now();
    if (!me) return;
    for (const t of tiles.values()) {
      const s = all[t.number], old = statsOld[t.number]; if (!t.share || !s) continue;
      if (t.live && old) {
        const sec = (now - old.now) / 1000;
        t.info.textContent = `${Math.round(s.rtt)} ms · ${Math.round((s.frames - old.frames) / sec)} fps · ${s.height}p`; if (hovered === t) step();
        if (s.slow > old.slow) toast(T("tooSlow"));
      } else t.info.textContent = "";
      statsOld[t.number] = { ...s, now };
    }
    if (me.sharing) { const s = await invoke("host_status"); if (s && me?.sharing) {
      const n = s.viewers.filter((v) => v.state === 2).length; $("shareInfo").textContent = T("watchedBy", n);
      if (shareStart && performance.now() - shareStart > 5000 && lastViewers !== null && !me.deaf) snd?.play(n > lastViewers ? "watched" : n < lastViewers ? "unwatched" : null);
      lastViewers = n;
    } }
  }
  setInterval(() => { if (me) for (const m of [me, ...members.values()]) { const on = m.mic && loud(m.meter); if (on !== m.talks) { m.talks = on; m.card?.el.classList.toggle("talking", on); } document.querySelector(`.inside[data-id="${m.id}"]`)?.classList.toggle("talking", on); } }, 150);

  // ---- Controls ----
  $("roomLeave").onclick = goodbye; $("roomCopy").onclick = () => copyRoom(me.code);
  for (const [button, part, name] of [["sideButton", "side", "noSide"], ["peopleButton", "people", "noPeople"]]) {
    const set = (hide) => { document.body.classList.toggle(name, hide); $(button).setAttribute("aria-expanded", String(!hide)); if (part === "side" && narrow.matches) follow(400); else stored("hide-" + part, hide ? "1" : ""); if (part === "people") { calm = !!me; $("peopleWord").textContent = T(hide ? "showPeople" : "hidePeople"); $("peopleToggle").setAttribute("aria-expanded", String(!hide)); } layout(); };
    $(button).onclick = () => set(!document.body.classList.contains(name)); set(stored("hide-" + part) === "1");
    // In a narrow window the rooms lie over the page: closed at first, and again after use.
    if (part === "side") { const fold = () => set(narrow.matches || stored("hide-side") === "1"); narrow.onchange = fold; if (narrow.matches) fold(); unfold = () => { if (narrow.matches && !document.body.classList.contains(name)) set(true); }; }
  }
  document.addEventListener("click", (e) => { if (e.target.closest("#frame > main,#roomList li") && !e.target.closest(".dots,.dropped")) unfold(); });
  $("dockMore").onclick = () => {
    const r = $("dockMore").getBoundingClientRect(), list = [["mic", T("micMore"), () => openPanel("mic", $("dockMore"))], ["cam", T("camMore"), () => openPanel("cam", $("dockMore"))], ["full", T(isFull() ? "unfull" : "full"), () => $("roomFull").click()], ...(me.call ? [] : [["invite", T("invite"), () => $("roomCopy").click()]])];
    if (tiles.size) list.unshift(["people", $("peopleWord").textContent, () => $("peopleButton").click()]);
    if (rank(me.pid)) list.push(["shield", T("manage"), () => $("manageButton").click()]);
    actions(me.room, list, r.left, r.top - 60 - list.length * 44);
  };
  $("peopleToggle").onclick = () => $("peopleButton").click();
  $("roomFull").onclick = () => fullscreen().then(() => wake());
  // The buttons have the last row to themselves, below the people, so they never lie over a picture. They come when the mouse is near their place, and go as soon as it leaves;
  // after a touch, or when they came by themselves, they stay for 3 seconds.
  // The rooms at the side and the people stay where they are, unless the settings say that they go while the mouse rests
  // over a shared screen. On the full screen the bar at the top goes with them, once neither of the two is there.
  const REST = 3000, SOON = 60, finger = matchMedia("(hover:none)"); let near = false, barsIdle = 0, goes = 0;
  const auto = (part) => stored("auto-" + part) === "on";
  const classes = document.body.classList, busy = () => !!menu.m || !!document.querySelector("dialog[open]");
  function floating() { const on = !!me && tiles.size > 0; if (on === classes.contains("float")) return; classes.toggle("float", on); if (!on) classes.remove("dockAway"); wake(); }
  function besideDock(x, y) {
    const d = $("dock"), r = $("room").getBoundingClientRect(), left = r.left + d.offsetLeft, top = r.top + d.offsetTop; // where it rests, also while it is away
    return d.offsetWidth > 0 && x > left - 40 && x < left + d.offsetWidth + 40 && y > top - 30 && y < (isFull() ? Infinity : top + d.offsetHeight + 46);
  }
  // Without a place: something else calls for the buttons, or a finger, which cannot come near without touching.
  function wake(x, y) {
    if (!me) return;
    if (AWAY.some((c) => classes.contains(c))) { if (classes.contains("quietBars")) instant = true; else calm = true; classes.remove(...AWAY); layout(); follow(400); }
    near = x !== undefined && !finger.matches && besideDock(x, y);
    if (near || x === undefined || finger.matches) { clearTimeout(idle); idle = 0; if (classes.contains("dockAway")) { classes.remove("dockAway"); follow(); } }
    if (!near) dockLater(x !== undefined && !finger.matches ? SOON : REST);
    clearTimeout(barsIdle); if (tiles.size && (isFull() || auto("side") || auto("people"))) barsIdle = setTimeout(restBars, REST);
  }
  function dockLater(ms = REST) { if (!classes.contains("float") || classes.contains("dockAway")) return; const at = performance.now() + ms; if (idle && at >= goes) return; clearTimeout(idle); goes = at; idle = setTimeout(restDock, ms); }
  function restDock() { idle = 0; if (!me || near || !classes.contains("float")) return; if (busy()) return dockLater(300); classes.add("dockAway"); follow(); }
  function restBars() {
    if (!me || !tiles.size) return;
    if (busy() || near || document.querySelector(":is(#titleBar,#side,#people,#closed,#chat):hover")) { barsIdle = setTimeout(restBars, REST); return; }
    const side = auto("side") && !narrow.matches, people = auto("people"), all = isFull() && !chat.at() && (side || classes.contains("noSide")) && (people || classes.contains("noPeople"));
    if (!side && !people && !all) return;
    classes.toggle("awaySide", side); classes.toggle("awayPeople", people); classes.toggle("quietBars", all); if (all) instant = true; else calm = true; layout(); follow(400);
  }
  addEventListener("mousemove", (e) => { if (me && e.moved && document.body.dataset.view === "room") wake(e.clientX, e.clientY); });
  document.documentElement.addEventListener("mouseleave", () => { near = false; if (me) dockLater(SOON); });
  // Ctrl and the wheel over a shared screen: closer to what lies under the mouse, inside the picture's own box, and back.
  function closer(t, x, y, turn) {
    const r = t.el.getBoundingClientRect(), old = t.part || { z: 1, x: 0, y: 0 }, z = Math.min(8, old.z * 1.2 ** turn), at = [(x - r.left) / r.width, (y - r.top) / r.height];
    const edge = (from, p) => Math.max(0, Math.min(1 - 1 / z, from + p / old.z - p / z)); // the point under the mouse stays there
    t.part = z < 1.02 ? { z: 1, x: 0, y: 0 } : { z, x: edge(old.x, at[0]), y: edge(old.y, at[1]) }; invoke("tile_zoom", { id: t.number, ...t.part });
  }
  const zoomed = ([n, x, y, turn]) => { const t = byNumber(n); if (!t) return; const r = t.el.getBoundingClientRect(); closer(t, r.left + x / devicePixelRatio, r.top + y / devicePixelRatio, turn); };
  addEventListener("wheel", (e) => {
    if (!e.ctrlKey || !me || written() || e.target.closest?.("#menu,#dock,#chat")) return;
    const t = [...tiles.values()].find((t) => { const r = t.el.getBoundingClientRect(); return t.number && t.live && !t.el.hidden && e.clientX >= r.left && e.clientX < r.right && e.clientY >= r.top && e.clientY < r.bottom; }); if (!t) return;
    e.preventDefault(); const d = e.deltaMode ? e.deltaY * 33 : e.deltaY; closer(t, e.clientX, e.clientY, -d / (Math.abs(d) < 50 ? 20 : 100)); // small ones: two fingers on a touchpad
  }, { passive: false });
  const camsChanged = () => { if (!me) return; for (const m of [me, ...members.values()]) m.large = undefined; syncTiles(); };
  const pingChanged = () => { if (me) for (const m of [me, ...members.values()]) showPing(m); }, modeChanged = () => { me?.modes.clear(); for (const m of members.values()) setPref(m, {}); };
  addEventListener("keydown", (e) => {
    if (e.key === "Escape" && menu.m && !me) return closeMenu(); if (!me || document.querySelector("dialog[open]")) return;
    if (e.key === "Escape") { if (menu.m) closeMenu(); else if (solo) alone(); else if (focused) toggleFocus(focused); else if (isFull()) fullscreen(false).then(() => wake()); }
    if (e.key === "F11") { e.preventDefault(); if (solo) alone(); else fullscreen().then(() => wake()); }
  });
  async function fillDevices() {
    const list = await navigator.mediaDevices.enumerateDevices();
    for (const [id, kind, key] of [["micSelect", "audioinput", "mic"], ["camSelect", "videoinput", "cam"], ["speakerSelect", "audiooutput", "speaker"]]) {
      const real = list.filter((d) => d.kind === kind && d.deviceId && !["default", "communications"].includes(d.deviceId));
      $(id).replaceChildren(make("option", { value: "", textContent: T("winDefault") }), ...real.map((d) => make("option", { value: d.deviceId, textContent: d.label || T("noLabel") })));
      $(id).value = real.some((d) => d.deviceId === stored(key)) ? stored(key) : "";
    }
  }
  // Names of devices are only told once one of them was allowed.
  async function devices(level) { $("micStart").checked = stored("micOn") !== "off"; await listen(level); await fillDevices(); }
  let openVoice = () => {};
  // A device was chosen, in the settings or beside the button.
  const use = {
    async mic(id) { stored("mic", id); await revoice(true); },
    async cam(id) { stored("cam", id); if (cam) await openCam().then(syncTiles).catch((e) => trouble(e, "aCam")); if (shown) { endPreview(); await look(menu.m); } },
    async speaker(id) { stored("speaker", id); await speaker(); },
  };
  for (const key of ["mic", "cam", "speaker"]) $(key + "Select").onchange = () => use[key]($(key + "Select").value);
  $("micStart").onchange = () => stored("micOn", $("micStart").checked ? "" : "off");
  navigator.mediaDevices.addEventListener("devicechange", () => { if ($("settings").open) fillDevices(); if (me && mic && !stored("mic")) openMic().catch(() => {}); });
  // Another language: everything that is on the page now is written again.
  function reword() { drawn = ""; renderRooms(); if (me) { renderBar(); syncTiles(); renderManage(); pingChanged(); } chat.reword(); $("peopleWord").textContent = T(document.body.classList.contains("noPeople") ? "showPeople" : "hidePeople"); }

  // While this account is here from another device too, a share of this one goes by a name of its own.
  const shareName = () => ([...members.values()].some(own) ? me.id : "");
  return { listen, hear, revoice, gateMoved, call: call_, endCall: () => { if (me?.call && !members.size) leave(T("callEnded")); }, recut: () => { if (me) follow(); }, member, membersOf, pidIn, roleOf, reach, appoint, mayArrange, mate: (...a) => mate(...a), talk: (uid) => { if (!chat.is("@" + uid, "dm")) chat.show("@" + uid, "dm"); }, letters: chat, onPeople: (f, g, m) => { onPeople = f; folk = g; mate = m; },
    shareName, doubled, go, visit, presence, renderRooms, heard, tileEvent, shaped, clicked, moved, zoomed, menuOn, shareEnded, inside: () => !!me, profile, reword, devices, camsChanged, autoChanged: () => wake(), chat: (v) => chat.hear(v), pingChanged, modeChanged, floating, actions, onAsk: (f) => { ask = f; }, onServer: (f) => { onServer = f; }, onVoice: (f) => { openVoice = f; }, forgetPresence: () => outside.clear() };
}
