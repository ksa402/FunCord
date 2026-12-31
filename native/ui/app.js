import { t as T, say, speak, lang, called } from "./i18n.js";
import { icon } from "./icons.js";
import { dress, remember, small } from "./faces.js";
import { rooms } from "./room.js";
import { mates } from "./mates.js";
import { folk } from "./folk.js";
import { calls } from "./calls.js";
import { sounds } from "./sounds.js";
import { COLOUR_NAMES, LOWEST, wanted } from "./voice.js";
const { invoke } = window.__TAURI__.core;
// Start and stop must reach the engine in the order they were asked for.
let queue = Promise.resolve();
const engine = (command, args) => (queue = queue.catch(() => {}).then(() => invoke(command, args)));
const $ = (id) => document.getElementById(id), all = (s) => document.querySelectorAll(s);
const stored = (key, value) => value === undefined ? localStorage.getItem(key) || "" : localStorage.setItem(key, value);
let settings, sharing = false, watching = null, timer = null;
for (const e of all("[data-i]")) e.prepend(icon(e.dataset.i));
say();

let invited = window.FUNCORD_INVITED || ""; // the room of the invitation that brought this person here
function show(id) {
  if (id === "home" && invited) { const code = invited; invited = ""; setTimeout(() => room.visit(code)); }
  for (const v of ["hello", "home", "room", "direct", "host", "watch"]) $(v).hidden = v !== id;
  document.body.dataset.view = id;
}
function toast(text) {
  $("toast").textContent = text; $("toast").classList.add("show");
  clearTimeout(toast.t); toast.t = setTimeout(() => $("toast").classList.remove("show"), 4500);
}
// Something else is in front, such as a game: nothing here moves then, and the computer's strength goes to the call and the screens.
addEventListener("blur", () => document.body.classList.add("resting")); addEventListener("focus", () => document.body.classList.remove("resting"));
toast.away = () => $("toast").classList.remove("show"); $("toast").onclick = toast.away;
function sure(title, text, yes, fn, bad) {
  $("sureTitle").textContent = title; $("sureText").textContent = text; $("sureYes").textContent = yes; $("sureYes").className = bad ? "danger" : "primary";
  $("sureYes").onclick = () => { $("sure").close(); fn(); }; $("sure").showModal();
}
// A press outside a window closes it, except where something typed would be lost.
for (const d of all("dialog")) d.addEventListener("mousedown", (e) => { if (e.target !== d || d.querySelector("form")) return; const r = d.getBoundingClientRect(); if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) d.close(); });
// The words beside a box are only words: what is pressed is the box itself. In a menu the whole row is one button.
document.addEventListener("click", (e) => { if (e.target.closest?.("label") && !e.target.closest("input,select,textarea,button,.at,#menu")) e.preventDefault(); }, true);
for (const b of all(".closeBox")) b.onclick = () => b.closest("dialog").close();

// Browsers report a movement also when the page changes beneath a resting mouse.
let rested = ""; addEventListener("mousemove", (e) => { const at = e.screenX + "," + e.screenY; e.moved = at !== rested; rested = at; }, true);

// ---- The window's own frame ----
let full = false;
async function fullscreen(on = null) { full = await invoke("fullscreen", { on }); document.body.classList.toggle("full", full); return full; }
const largeIcon = async () => { const max = await invoke("window_do", { what: "" }); $("winLarge").replaceChildren(icon(max ? "winBack" : "winLarge")); };
for (const [id, what] of [["winSmall", "small"], ["winLarge", "large"], ["winClose", "close"]]) $(id).onclick = () => invoke("window_do", { what });
$("titleBar").onmousedown = (e) => { if (e.button || full || e.target.closest("button")) return; e.preventDefault(); invoke("window_do", { what: e.detail === 2 ? "large" : "drag" }); };
addEventListener("resize", largeIcon); largeIcon();

async function renderHome() {
  settings = await invoke("state"); remember(settings.faceKey, settings.face);
  $("myCode").textContent = $("hostCode").textContent = settings.code;
  if (document.activeElement !== $("name")) $("name").value = settings.name;
  $("meHandle").textContent = settings.handle ? "@" + settings.handle : ""; if (document.activeElement !== $("myHandle")) $("myHandle").value = settings.handle; friends.paint();
  $("meName").textContent = called(settings.name); $("faceDrop").hidden = !settings.face;
  for (const e of [$("meFace"), ...all(".faceNow")]) { e.firstChild || e.append(document.createElement("span")); dress(e.firstChild, settings.name || "+", settings.faceKey); if (!settings.name) e.firstChild.style.setProperty("--c", "var(--raise2)"); }
  room.renderRooms(); $("version").textContent = "FunCord " + settings.version;
  $("friendsBox").hidden = !settings.friends.length;
  $("friends").replaceChildren(...settings.friends.map((f) => item(called(f.name), "", [
    [T("watch"), () => startWatch(f.code)],
    [T("remove"), async () => { await invoke("forget_friend", { code: f.code }); renderHome(); }],
  ])));
}
function item(title, detail, buttons) {
  const li = document.createElement("li"), box = document.createElement("div"), b = document.createElement("b");
  b.textContent = title; box.append(b);
  if (detail) { const s = document.createElement("small"); s.textContent = detail; box.append(s); }
  li.append(box, ...buttons.map(([text, fn]) => { const btn = document.createElement("button"); btn.textContent = text; btn.onclick = fn; return btn; }));
  return li;
}

// ---- Who one is: name, picture, account ----
let newFace = null; // chosen before there is a name
for (const b of all(".facePick:not(#iconPick)")) b.onclick = () => $("faceFile").click(); $("faceChange").onclick = () => $("faceFile").click();
$("faceFile").onchange = async () => {
  const f = $("faceFile").files[0]; $("faceFile").value = ""; if (!f) return;
  let face; try { face = await small(f); } catch { return toast(T("badFace")); }
  if (settings.name) return profile(settings.name, face);
  newFace = face; for (const e of all(".faceNow")) { remember("new", face); dress(e.firstChild, "+", ""); const i = new Image(); i.src = face; e.firstChild.append(i); }
};
$("faceDrop").onclick = () => profile(settings.name, "");
async function profile(name, face = null) { await invoke("set_profile", { name, face }); await renderHome(); await room.profile(); }
$("name").onchange = () => { const n = $("name").value.trim(); if (n) profile(n); else { $("name").value = settings.name; toast(T("needName")); } };
$("helloForm").onsubmit = async (e) => {
  e.preventDefault(); const n = $("helloName").value.trim();
  if (!n) { $("helloWrong").textContent = T("needName"); $("helloName").classList.remove("shake"); void $("helloName").offsetWidth; $("helloName").classList.add("shake"); return $("helloName").focus(); }
  if (settings.signed) { const wrong = await friends.setHandle($("helloHandle").value); if (wrong) { $("helloWrong").textContent = wrong; return $("helloHandle").focus(); } }
  await profile(n, newFace); newFace = null; show("home"); renderHome();
};
$("helloName").oninput = () => { $("helloWrong").textContent = ""; };
$("keyCopy").onclick = async () => { await invoke("clipboard", { text: await invoke("account_key") }); toast(T("keyCopied")); };
for (const b of all(".useKey")) b.onclick = () => { if (room.inside()) return toast(T("keyRoom")); $("keyInput").value = ""; $("keyNote").textContent = settings.name ? T("keyReplace") : ""; $("keyBox").showModal(); };
$("keyPaste").onclick = async () => { $("keyInput").value = (await invoke("clipboard", { text: null })).trim(); };
$("keyForm").onsubmit = async (e) => {
  e.preventDefault(); $("keyNote").textContent = T("checking"); $("keyGo").disabled = true;
  try { await invoke("account_use", { key: $("keyInput").value }); room.forgetPresence(); await renderHome(); $("keyBox").close(); $("settings").close(); show("home"); toast(T("welcomeBack", settings.name)); }
  catch (x) { $("keyNote").textContent = T({ key: "keyBad", unknown: "keyUnknown", room: "keyRoom" }[x] || "keySilent"); }
  $("keyGo").disabled = false;
};

// ---- Rooms: new, or with a code ----
for (const b of all(".signOpen")) b.onclick = () => openSettings("profile");
for (const b of all(".addRoom")) b.onclick = () => $("addBox").showModal();
for (const [button, box, field] of [[".makeRoom", "makeBox", "newRoomName"], [".useCode", "codeBox", "joinCode"]]) for (const b of all(button)) b.onclick = () => { $("addBox").close(); $(box).showModal(); $(field).focus(); };

// ---- Settings ----
function choice(id, options, get, set, draw) {
  const paint = () => $(id).replaceChildren(...options.map((o) => {
    const b = document.createElement("button"); b.type = "button"; b.dataset.value = o[0]; b.setAttribute("aria-pressed", String(get() === o[0])); b.append(...(draw ? draw(o) : [T(o[1])]));
    b.onclick = async () => { await set(o[0]); for (const x of $(id).children) x.setAttribute("aria-pressed", String(x.dataset.value === o[0])); }; return b;
  }));
  paint(); painters.push(paint);
}
const painters = [], el = (tag, text) => { const e = document.createElement(tag); e.textContent = text; return e; };
async function setLang(to) { speak(to); await invoke("set_lang", { lang: to }); for (const p of painters) p(); showMode(); await renderHome(); room.reword(); call.reword(); who.paint(); if (document.body.dataset.view === "hello") enterHello(!$("helloForm").hidden); }
for (const id of ["langChoice", "helloLang", "firstLang"]) choice(id, [["ar", "العربية"], ["en", "English"]], () => lang, setLang, (o) => [o[1]]);
choice("themeChoice", [["dark", "dark", "#16171b", "#1f2126"], ["black", "black", "#000", "#17181b"], ["light", "light", "#dfe2e9", "#fff"]], () => document.documentElement.dataset.theme, (v) => { document.documentElement.dataset.theme = v; invoke("set_theme", { theme: v }); },
  (o) => { const i = document.createElement("i"); i.style.setProperty("--a", o[2]); i.style.setProperty("--b", o[3]); return [i, T(o[1])]; });
choice("modeChoice", [["fast", "sFast", "sFastText"], ["sharp", "sSharp", "sSharpText"]], () => stored("watchMode") || "fast", (v) => { stored("watchMode", v); once = null; room.modeChanged(); showMode(); }, (o) => [el("b", T(o[1])), el("small", T(o[2]))]);
choice("camsChoice", [["", "camsUp"], ["below", "camsDown"]], () => stored("camPlace"), (v) => { stored("camPlace", v); room.camsChanged(); });
choice("pingChoice", [["", "pAll"], ["mine", "pMine"], ["none", "pNone"]], () => stored("ping"), (v) => { stored("ping", v); room.pingChanged(); });
const dockSize = () => { document.body.dataset.dock = stored("dockSize") || "s"; }; dockSize();
choice("dockSize", [["s", "sizeS"], ["m", "sizeM"], ["l", "sizeL"]], () => stored("dockSize") || "s", (v) => { stored("dockSize", v); dockSize(); });
// Whose messages stand on which side. Until it is chosen, one's own are where the language begins: right in Arabic, left in English.
const sideOf = (who) => stored("side" + who) || ((who === "Mine") === (lang === "ar") ? "right" : "left"), sides = () => { $("chatRows").dataset.mine = sideOf("Mine"); $("chatRows").dataset.theirs = sideOf("Theirs"); };
for (const [id, who] of [["sideMine", "Mine"], ["sideTheirs", "Theirs"]]) choice(id, [["right", "toRight"], ["left", "toLeft"]], () => sideOf(who), (v) => { stored("side" + who, v); sides(); }); painters.push(sides); sides();

// ---- One's voice: when it passes, noise, and how it sounds ----
const percent = (dB) => Math.max(0, Math.min(100, dB - LOWEST)) + "%"; let listening = false;
function level(v) { if (v.failed) return void ($("cleanNote").textContent = T("cleanFailed")); const g = $("gate").style; g.setProperty("--now", percent(v.level)); if (wanted().limit === "auto") g.setProperty("--at", percent(v.limit)); $("gate").classList.toggle("open", v.open); }
function voicePane() {
  const w = wanted(), auto = w.limit === "auto", at = auto ? Number(stored("gateAt") || -50) : w.limit; $("gateAuto").checked = auto; $("gateAt").hidden = $("gateNow").hidden = auto; $("gateAt").value = at; $("gateNow").textContent = at <= LOWEST ? T("gateAll") : at + " dB"; $("gate").classList.toggle("auto", auto); if (!auto) $("gate").style.setProperty("--at", percent(at));
  $("gateText").textContent = T(auto ? "gateAutoText" : "gateHandText"); $("clean").checked = w.clean; $("cleanNote").textContent = T("cleanText"); $("hearMe").setAttribute("aria-pressed", String(!!voicePane.hear)); $("hearMe").querySelector("span").textContent = T(voicePane.hear ? "hearStop" : "hearMe");
}
function voiceOpen(on) { if (on === listening) return; listening = on; voicePane.hear = false; if (on) { voicePane(); room.devices(level); } else room.listen(null); }
$("gateAuto").onchange = () => { stored("gate", $("gateAuto").checked ? "" : "off"); voicePane(); room.revoice(); };
$("gateAt").oninput = () => { stored("gateAt", $("gateAt").value); voicePane(); room.gateMoved(); }; $("gateAt").onchange = () => room.revoice();
$("clean").onchange = () => { stored("clean", $("clean").checked ? "on" : ""); voicePane(); room.revoice(true); };
const colours = () => { $("colour").replaceChildren(...["", ...COLOUR_NAMES].map((n) => Object.assign(el("option", T("colour" + (n || "None"))), { value: n }))); $("colour").value = wanted().colour; }; painters.push(colours, voicePane); colours();
$("colour").onchange = () => { stored("colour", $("colour").value); room.revoice(); };
$("hearMe").onclick = () => { voicePane.hear = !voicePane.hear; voicePane(); room.hear(voicePane.hear); };
$("settings").addEventListener("close", () => voiceOpen(false));

// ---- Private calls and messages ----
function privatePane() { $("callsOn").checked = !stored("noCalls"); $("ringBusy").checked = stored("ringBusy") === "on"; $("lettersOn").checked = !friends.quiet(); $("lettersRow").hidden = !settings.signed; }
$("callsOn").onchange = () => stored("noCalls", $("callsOn").checked ? "" : "1"); $("ringBusy").onchange = () => stored("ringBusy", $("ringBusy").checked ? "on" : "");
for (const [id, key] of [["autoSide", "auto-side"], ["autoPeople", "auto-people"]]) { $(id).checked = stored(key) === "on"; $(id).onchange = () => { stored(key, $(id).checked ? "on" : ""); room.autoChanged(); }; }
$("lettersOn").onchange = async () => { const on = $("lettersOn").checked, r = await invoke("mate_quiet", { on: !on }).catch(() => null); if (!r?.ok) { $("lettersOn").checked = !on; toast(T("signSilent")); } };
function openSettings(tab) {
  for (const b of all("#tabs button")) b.setAttribute("aria-selected", String(b.dataset.tab === tab)); for (const p of all("#panes > div")) p.hidden = p.dataset.pane !== tab; if (tab === "battery") battery();
  voiceOpen(tab === "voice"); if (tab === "profile") privatePane(); if (tab === "sounds") snd.draw(); if (!$("settings").open) $("settings").showModal();
}
// What may end a call on a phone while another app is open: Android's battery saver, and the maker's own.
const MAKERS = [["batHuawei", /huawei|honor/], ["batXiaomi", /xiaomi|redmi|poco/], ["batSamsung", /samsung/], ["batOppo", /oppo|realme|oneplus/], ["batVivo", /vivo|iqoo/]];
async function battery(state = invoke("battery")) {
  const v = await Promise.resolve(state).catch(() => null); if (!v) return;
  $("batteryState").textContent = T(v.free ? "batFree" : "batNotFree"); $("batteryState").className = v.free ? "good" : "bad"; $("batteryAsk").hidden = v.free; $("batterySaver").hidden = !v.saver;
  $("batterySteps").replaceChildren(...T(MAKERS.find(([, m]) => m.test(v.maker))?.[0] || "batOther").split("|").map((s) => el("li", s)));
}
$("batteryAsk").onclick = () => battery(invoke("battery_ask")); $("batteryMaker").onclick = () => invoke("battery_maker"); document.addEventListener("visibilitychange", () => { if (!document.hidden && $("settings").open && !document.querySelector("[data-pane=battery]").hidden) battery(); });
for (const b of all("#tabs button")) b.onclick = () => openSettings(b.dataset.tab);
$("settingsButton").onclick = () => openSettings("look"); $("meButton").onclick = () => openSettings("profile");
$("directButton").onclick = () => { $("settings").close(); if (!room.inside()) show("direct"); else toast(T("keyRoom")); }; $("directBack").onclick = () => show("home");
$("report").onclick = async () => { await invoke("clipboard", { text: await invoke("report") }); toast(T("reportCopied")); };
$("copyCode").onclick = $("copyCode2").onclick = async () => { await invoke("clipboard", { text: await invoke("invite", { code: settings.code }) }); toast(T("mineCopied")); };
$("newCode").onclick = () => sure(T("newCodeTitle"), T("newCodeText"), T("newCodeYes"), async () => { await invoke("new_code"); await renderHome(); toast(T("newCodeDone")); });

// ---- Someone's own server ----
$("serverButton").onclick = () => { $("serverAddress").value = settings.server; $("serverNote").textContent = ""; $("serverUsual").hidden = !settings.server || !settings.usual; $("serverBox").showModal(); };
async function useServer(address) {
  $("serverNote").textContent = address ? T("serverTry") : ""; $("serverSave").disabled = true;
  try { await invoke("set_server", { address }); await renderHome(); await friends.look(); $("serverBox").close(); toast(T(settings.server ? "serverOn" : "serverOff")); }
  catch (e) { $("serverNote").textContent = T(e === "address" ? "serverBad" : "serverSilent"); }
  $("serverSave").disabled = false;
}
$("serverForm").onsubmit = (e) => { e.preventDefault(); useServer($("serverAddress").value.trim()); };
$("serverUsual").onclick = () => useServer("");

// ---- Sharing ----
let picked = null, inRoom = false, started = null;
$("startShare").onclick = () => pick(false);
async function pick(forRoom, done) {
  inRoom = forRoom; started = done; picked = null; $("goShare").disabled = true; $("goShare").textContent = T("pickFirst");
  $("quality").value = settings.quality; $("withAudio").checked = settings.audio; $("noVoice").checked = settings.noVoice; $("noVoice").disabled = !settings.audio;
  $("picker").showModal(); await list(true);
}
// The window opens at once and at its full size. The names are there immediately, and each small picture comes when it is ready.
const pictures = new Map(); let turn = 0;
async function list(screen) {
  const mine = ++turn, found = await invoke("list_sources"); if (mine !== turn) return; const one = found[0]?.id === "ask"; let n = 0;
  picked = null; $("goShare").disabled = true; $("goShare").textContent = T("pickFirst"); $("picker").classList.toggle("one", one); $("kinds").hidden = one;
  $("kindScreen").setAttribute("aria-pressed", String(screen)); $("kindApp").setAttribute("aria-pressed", String(!screen));
  for (const id of pictures.keys()) if (!found.some((s) => s.id === id)) pictures.delete(id);
  const wanted = [], cards = found.map((s) => {
    const b = document.createElement("button"), img = document.createElement("img"), name = document.createElement("span"), detail = document.createElement("small"), check = document.createElement("span");
    b.className = "source"; b.type = "button"; b.setAttribute("aria-pressed", "false"); check.className = "check"; check.append(icon("check"), T("picked"));
    if (s.screen) n++; s.label = name.textContent = s.screen ? (s.primary ? T("mainScreen") : T("screenN", n)) : s.name; name.title = s.label;
    const draw = (src) => { if (src) { s.image = img.src = src; b.classList.add("seen"); } }; img.alt = ""; draw(s.image || pictures.get(s.id)); if (!one && !s.image) wanted.push([s, draw]);
    detail.textContent = s.detail; detail.dir = "ltr"; b.append(img, name, detail, check);
    b.ondblclick = () => { if (!$("goShare").disabled) $("goShare").click(); };
    b.onclick = () => { picked = s; $("goShare").disabled = false; $("goShare").textContent = T("shareIt", s.label); for (const x of $("sources").children) x.setAttribute("aria-pressed", String(x === b)); };
    return b;
  }).filter((_, i) => one || found[i].screen === screen);
  if (!cards.length) { const p = document.createElement("p"); p.className = "none"; p.textContent = T("noApps"); cards.push(p); }
  $("sources").replaceChildren(...cards); $("sources").scrollTop = 0; if (screen || one) cards[0].click?.();
  // What is looked at first, and then the other kind, so that it is ready when pressed.
  wanted.sort(([a], [b]) => (b.screen === screen) - (a.screen === screen));
  const work = async () => { for (let w; mine === turn && $("picker").open && (w = wanted.shift()); ) { const src = await invoke("source_picture", { id: w[0].id }).catch(() => ""); if (src) { pictures.set(w[0].id, src); w[1](src); } } };
  for (let i = 0; i < 4; i++) work();
}
$("kindScreen").onclick = () => list(true); $("kindApp").onclick = () => list(false); $("picker").onclose = () => { turn++; };
$("withAudio").onchange = () => { $("noVoice").disabled = !$("withAudio").checked; };
$("cancelPick").onclick = () => $("picker").close();
$("goShare").onclick = async () => {
  $("goShare").disabled = true; $("goShare").textContent = T("opening");
  let code; try { code = await engine("host_start", { source: picked.id, quality: $("quality").value, audio: $("withAudio").checked, noVoice: $("noVoice").checked, room: inRoom, second: inRoom ? room.shareName() : "" }); }
  catch (e) { console.warn(e); $("goShare").disabled = false; $("goShare").textContent = T("shareIt", picked.label); return toast(T("pickFail")); }
  $("picker").close(); settings = await invoke("state");
  if (inRoom) return started(picked.label, code);
  $("preview").src = picked.image || ""; sharing = true; last.clear();
  show("host"); renderViewers(); clearInterval(timer); timer = setInterval(renderViewers, 1000);
};
async function stopShare(message) {
  if (!sharing) return;
  sharing = false; clearInterval(timer);
  if (message) toast(message);
  show("home"); renderHome(); await engine("host_stop");
}
$("stopShare").onclick = () => stopShare();

const last = new Map();
async function renderViewers() {
  const s = await invoke("host_status");
  if (!s || !sharing) return;
  const rows = s.viewers.map((p) => {
    const old = last.get(p.id), now = { bytes: p.bytes, frames: p.frames, ms: s.ms };
    let detail = ["", T("connecting"), "", T("vFailed")][p.state];
    if (p.state === 2 && old && s.ms > old.ms) { const t = (s.ms - old.ms) / 1000; detail = `${T("frames", Math.round((p.frames - old.frames) / t))} · ${(((p.bytes - old.bytes) * 8) / t / 1e6).toFixed(1)} Mbps${p.lite ? " · " + T("vLite") : ""}`; }
    if (!old || s.ms - old.ms > 700) last.set(p.id, now);
    return [p, detail];
  });
  // Rebuild only when the list changes, so buttons stay clickable and focused.
  const key = rows.map(([p]) => p.id).join();
  if ($("viewers").dataset.key !== key || rows.length !== $("viewers").children.length) {
    $("viewers").dataset.key = key;
    $("viewers").replaceChildren(...rows.map(([p]) => item(called(p.name), " ", [[T("sendOut"), () => invoke("host_kick", { id: p.id }).then(renderViewers)]])));
  }
  rows.forEach(([, d], i) => { if (d) $("viewers").children[i].querySelector("small").textContent = d; });
  $("noViewers").hidden = rows.length > 0;
  const v = s.video; $("hostInfo").textContent = v.width ? `\u2066${v.width}×${v.height} · ${v.fps} fps\u2069` : "";
}

// ---- Watching one person ----
const format = (t) => { const [c, host] = String(t).split("@"); return plain(c) + (host === undefined ? "" : "@" + host.trim()); };
const plain = (t) => (t.toUpperCase().replace(/[^0-9A-Z]/g, "").slice(0, 16).match(/.{1,4}/g) || []).join("-");
$("paste").onclick = async () => { $("watchCode").value = format(await invoke("clipboard", { text: null })); };
$("watchCode").onblur = () => { $("watchCode").value = format($("watchCode").value); };
$("watchForm").onsubmit = (e) => { e.preventDefault(); startWatch($("watchCode").value); };
const STATES = { connecting: ["connecting"], waiting: ["wWaiting", "wWaitingText"], asking: ["wAsking", "wAskingText"], reconnecting: ["wLost", "wLostText"], blocked: ["wBlocked", "wBlockedText"] };
let live = false, barShown = true, idle;
function setState(state) {
  live = state === "live"; $("watchStatus").hidden = live;
  if (!live) { const [a, b] = STATES[state]; $("statusTitle").textContent = T(a); $("statusText").textContent = b ? T(b) : ""; $("stats").textContent = ""; }
  wake();
}
// The picture is a native surface above this page: the bar is the strip it leaves uncovered.
function layout() {
  const d = devicePixelRatio; invoke("video_layout", { visible: live && !!watching, top: full ? 0 : Math.round($("titleBar").offsetHeight * d), bar: barShown ? Math.ceil($("bar").getBoundingClientRect().height * d) : 0 });
}
function wake() {
  const changed = !barShown || !live; barShown = true; clearTimeout(idle);
  idle = setTimeout(() => { if (live && !$("bar").matches(":hover")) { barShown = false; layout(); } else if (live) wake(); }, 2500);
  if (changed || wake.live !== live) { wake.live = live; layout(); }
}
addEventListener("resize", () => watching && layout());
async function startWatch(input) {
  const code = format(input);
  $("hostName").textContent = settings.friends.find((f) => f.code === code)?.name || "";
  watching = code; once = null; showMode(); show("watch"); setState("connecting");
  try { await engine("view_start", { code, fast: fast() }); }
  catch (e) { return stopWatch(T({ code: "codeShort", own: "codeOwn" }[e] || "sHere"), "direct"); }
  let old = null, slowAt = 0, slowTime = performance.now();
  clearInterval(timer);
  timer = setInterval(async () => {
    const s = await invoke("view_status"), now = performance.now(); if (!s) return;
    if (old && live) {
      const t = (now - old.now) / 1000;
      $("stats").textContent = `${s.width}×${s.height} · ${Math.round((s.frames - old.frames) / t)} fps · ${(((s.bytes - old.bytes) * 8) / t / 1e6).toFixed(1)} Mbps · ${Math.round(s.rtt)} ms${s.slow > slowAt ? " · " + T("cantKeep") : ""}`;
      if (now - slowTime > 15000) { slowAt = s.slow; slowTime = now; }
    }
    old = { ...s, now };
  }, 1000);
}
async function stopWatch(message, to = "home") {
  if (!watching) return;
  watching = null; live = false; clearInterval(timer); clearTimeout(idle); layout();
  if (message) toast(message);
  if (full) fullscreen(false);
  show(to); renderHome(); await engine("view_stop");
}
let once = null; const fast = () => once ?? stored("watchMode") !== "sharp", showMode = () => { $("watchMode").textContent = T(fast() ? "fast" : "sharp"); };
$("watchMode").onclick = () => { once = !fast(); showMode(); invoke("view_mode", { fast: once }); };
$("leave").onclick = () => stopWatch();
// The wheel over anything that sets how loud something is turns it; two presses bring back the usual 100%.
const loudness = (e) => (e.target.closest?.("button") ? null : e.target.closest?.(".level,.volume")?.querySelector("input[type=range]"));
const turnTo = (s, v) => { const old = s.value; s.value = v; if (s.value !== old) s.dispatchEvent(new Event("input", { bubbles: true })); }; let turned = 0;
addEventListener("wheel", (e) => {
  const s = !e.ctrlKey && loudness(e); if (!s) return; e.preventDefault(); const d = e.deltaMode ? e.deltaY * 33 : e.deltaY;
  if (Math.sign(d) !== Math.sign(turned)) turned = 0; turned += d; if (Math.abs(turned) < 50) return; // a touchpad speaks in small pieces
  turned = 0; turnTo(s, +s.value + (d < 0 ? 5 : -5));
}, { passive: false });
addEventListener("dblclick", (e) => { const s = loudness(e); if (s) turnTo(s, 100); });
$("volume").oninput = () => invoke("set_volume", { value: +$("volume").value });
const toggleFull = () => fullscreen().then(layout);
$("full").onclick = toggleFull; $("watch").onmousemove = (e) => { if (e.moved) wake(); };
addEventListener("keydown", (e) => {
  if (!watching) return;
  wake();
  if (e.key === "Escape") fullscreen(false).then(layout);
  if (e.key === "f" || e.key === "F11") { e.preventDefault(); toggleFull(); }
});

// ---- Rooms ----
const snd = sounds({ $, stored });
const room = rooms({ invoke, engine, $, toast, show, format, home: renderHome, settings: () => settings, pick, fullscreen, isFull: () => full, sure, sounds: snd });
room.onVoice(() => openSettings("voice")); showMode();
$("newRoom").onsubmit = async (e) => { e.preventDefault(); const name = $("newRoomName").value.trim() || T("roomNamePh"); $("newRoomName").value = ""; $("makeBox").close(); room.go(await invoke("new_room_code"), name); };
$("joinRoom").onsubmit = (e) => { e.preventDefault(); const code = $("joinCode").value; $("joinCode").value = ""; $("codeBox").close(); room.visit(code); };
$("joinPaste").onclick = async () => { $("joinCode").value = format(await invoke("clipboard", { text: null })); };

// ---- Google, the username and friends ----
const call = calls({ invoke, $, toast, stored, settings: () => settings, room, format });
const friends = mates({ deeds: (p) => who.deeds(p), call: call.start, letters: () => room.letters, talk: (uid) => room.talk(uid), invoke, $, all, toast, sure, stored, settings: () => settings, renderHome, enterHello, inRoom: () => room.inside(), menu: (...a) => room.actions(...a), tabbed: () => room.renderRooms(), started: () => { room.forgetPresence(); room.profile(); } });
const who = folk({ invoke, $, toast, sure, settings: () => settings, room, friends, call: call.start, openSettings });
room.onPeople((letters) => { if (letters) friends.paint(); who.paint(); }, { ...who, write: (k) => friends.write(k.mate.uid) }, friends.find);
room.onAsk(friends.ask); room.onServer(() => friends.turn("rooms"));
// Which of the first screens is needed: signing in, or the name (and username), or none.
function enterHello(plain = false) {
  $("serverFirst").hidden = !settings.homeless;
  if (settings.homeless) { $("signIn").hidden = $("helloForm").hidden = true; show("hello"); $("firstAddress").focus(); return true; }
  const need = settings.signed ? !settings.handle || !settings.name : plain ? !settings.name : !stored("noAccount") || !settings.name;
  if (!need) { if (document.body.dataset.view === "hello") show("home"); return false; }
  const form = settings.signed || plain; $("signIn").hidden = form; $("helloForm").hidden = !form; $("handleRow").hidden = !settings.signed; $("helloBack").hidden = settings.signed || friends.google() === false; $("helloForm").querySelector(".useKey").hidden = settings.signed || friends.google() !== false;
  $("helloTitle").textContent = T(settings.signed ? "almost" : "helloTitle"); $("helloText").textContent = T(settings.signed ? "almostText" : "helloText"); $("helloWrong").textContent = "";
  if (!$("helloName").value) $("helloName").value = settings.name;
  show("hello"); if (form) (settings.name ? $("helloHandle") : $("helloName")).focus(); return true;
}
// The public program knows no server: an invitation names one, or this person has their own.
$("serverFirst").onsubmit = async (e) => {
  e.preventDefault(); const text = $("firstAddress").value.trim(), [code, host] = text.includes("@") ? text.split("@") : ["", text];
  if (!text) return $("firstAddress").focus(); if (/^([0-9a-z]{4}[- ]?){4,6}$/i.test(text)) { $("firstNote").textContent = T("firstShort"); return; }
  $("firstNote").textContent = ""; $("firstGo").disabled = true; $("firstGo").textContent = T("serverTry");
  try { await invoke("set_server", { address: host }); invited = plain(code).length === 19 ? format(text) : ""; await renderHome(); if (!enterHello()) show("home"); await friends.look(); }
  catch (x) { $("firstNote").textContent = T(x === "address" ? "serverBad" : "serverSilent"); }
  $("firstGo").disabled = false; $("firstGo").textContent = T("goOn");
};
$("firstAddress").oninput = () => { $("firstNote").textContent = ""; }; $("firstGuide").onclick = () => invoke("open_guide");
$("noAccount").onclick = () => { stored("noAccount", "1"); if (!enterHello(true)) show("home"); };
$("helloBack").onclick = () => { stored("noAccount", ""); enterHello(); };

// ---- New versions ----
let fresh = "";
function updateNews({ state, version, part }) {
  if (state === "getting" || state === "installing") {
    $("updateText").textContent = T(state === "getting" ? "upGetting" : "upInstalling", version); $("updateBar").style.width = part + "%"; $("updateLater").hidden = state !== "getting";
    if (!$("updateBox").open && !updateNews.later) $("updateBox").showModal(); return;
  }
  $("updateBox").close(); if (state === "ready") fresh = version;
  for (const b of all("#updateButton,#updateCard")) { b.hidden = !fresh; b.replaceChildren(icon("download"), el("span", T("upButton", fresh))); }
}
$("updateBox").oncancel = (e) => e.preventDefault();
$("updateLater").onclick = () => { updateNews.later = true; $("updateBox").close(); invoke("update_later"); };
for (const b of all("#updateButton,#updateCard")) b.onclick = async () => { updateNews.later = false; b.disabled = true; try { await invoke("update_now"); } catch (e) { toast(T({ room: "upRoom", blocked: "upBlocked" }[e] || "upFailed")); } b.disabled = false; };

// ---- Events from the engine ----
const ended = (message) => { room.shareEnded(message); stopShare(message); };
const events = {
  room: (v) => room.heard(v),
  presence: (v) => room.presence(v),
  tile: (v) => room.tileEvent(v),
  chat: (v) => room.chat(v),
  update: updateNews,
  account: () => renderHome(),
  people: (v) => { friends.hear(v); who.paint(); if ($("settings").open) privatePane(); },
  ring: (v) => call.hear(v),
  "signed-out": () => { toast(T("signedOut")); renderHome(); },
  "video-shape": ([key, w, h]) => { if (key) room.shaped(key, w / h); },
  "video-click": (key) => { if (key) room.clicked(key); },
  "sound-limited": (silent) => toast(T(silent ? "silentShare" : "discordHeard")),
  "host-fatal": (code) => ended(T(code === 4001 ? "twiceShare" : "codeRefused")),
  "host-ended": () => ended(T("shareEnded")),
  "view-state": (s) => watching && setState(s),
  "view-error": () => toast(T("noDecode")),
  "host-name": async (name) => {
    if (!watching) return;
    $("hostName").textContent = called(name);
    if (settings.friends.find((f) => f.code === watching)?.name === name) return;
    await invoke("remember_friend", { code: watching, name }); settings = await invoke("state");
  },
  "view-fatal": (c) => stopWatch(T(c === 4010 ? "gotRemoved" : c === 4008 ? "viewersFull" : "noConnection")),
  "video-mouse": (v) => (v[0] ? room.moved(v) : wake()),
  "video-zoom": (v) => { if (v[0]) room.zoomed(v); },
  "video-menu": (v) => { if (v[0]) room.menuOn(v); },
  "video-dblclick": (key) => { if (key) room.doubled(key); else if (!room.inside()) toggleFull(); },
};
await window.__TAURI__.event.listen("ui", ({ payload }) => events[payload.e]?.(payload.v));
await invoke("set_lang", { lang }); // whatever opens outside this page (the guide, signing in) speaks the language seen here, also when nobody chose one
await renderHome(); invoke("update_news").then((news) => { if (news) updateNews(news); }); // not waited for: a phone asks GitHub first
 friends.hear(await invoke("people_now")); if (!enterHello()) show("home"); room.renderRooms(); friends.look();
await invoke("watch_rooms");
const back = await invoke("came_back");
if (back.died) { toast(T("pageDied")); if (back.room) room.go(back.room, undefined, stored("at:" + back.room)); }
