// Signing in with Google, the username, and friends: who they are, who asks, and who is here now.
import { t as T, called } from "./i18n.js";
import { icon } from "./icons.js";
import { avatar } from "./faces.js";
import { onHold } from "./touch.js";
export function mates({ invoke, $, all, toast, sure, stored, settings, renderHome, enterHello, inRoom, menu, started, tabbed, deeds, call, letters, talk }) {
  let now = { handle: "", list: [], connected: false, turn: 0 }, met = 0, google = null, tab = "rooms", trying = false, drawn = "";
  const make = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };
  const send = async (what, value) => { try { return await invoke("people_ask", { what, value }); } catch { return { ok: false, why: "silent" }; } };
  const WHY = { nobody: "askNobody", self: "askSelf", already: "askAlready", many: "askMany", silent: "signSilent", bad: "handleBad", taken: "handleTaken" };
  const plain = (h) => h.trim().replace(/^@/, "").toLowerCase(), proper = (h) => /^[a-z0-9](?:[a-z0-9]|[._](?![._])){1,18}[a-z0-9]$/.test(h);

  // ---- The list ----
  const SORT = { asks: 0, friend: 1, asked: 3 };
  function paint() {
    const s = settings(); if (!s) return;
    $("signedPane").hidden = !s.signed; $("unsignedPane").hidden = s.signed || google === false; $("keyPane").hidden = s.signed || google !== false;
    document.querySelector("[data-side=mates]").setAttribute("aria-pressed", String(tab === "mates")); document.body.dataset.list = tab;
    $("roomList").hidden = tab !== "rooms"; $("mates").hidden = tab !== "mates"; $("addMate").hidden = tab !== "mates" || !s.signed;
    const list = s.signed ? [...now.list].sort((a, b) => SORT[a.state] - SORT[b.state] || b.online - a.online || a.name.localeCompare(b.name)) : [], news = (p) => p.state === "friend" && letters().unread("@" + p.uid, "dm"), asks = list.filter((p) => p.state === "asks" || news(p)).length;
    $("asksCount").hidden = !asks; $("asksCount").textContent = asks;
    const note = !s.signed ? "matesOff" : !now.connected && !list.length ? "matesLost" : list.length ? "" : "noMates";
    $("matesNote").hidden = !note; $("matesNote").textContent = note ? T(note) : ""; $("matesSign").hidden = s.signed || google === false;
    const key = JSON.stringify([list.map((p) => [p, news(p), letters().is("@" + p.uid, "dm")]), document.documentElement.lang]); if (key === drawn) return; drawn = key;
    $("mateList").replaceChildren(...list.map((p) => {
      const li = make("li", { className: `mate ${p.state === "friend" ? (p.online ? "on" : "away") : ""}${news(p) ? " unread" : ""}${letters().is("@" + p.uid, "dm") ? " chosen" : ""}`, title: p.state === "friend" ? T(p.online ? "isOnline" : "isOffline") : "" });
      const under = p.state === "asks" ? T("asks") : p.state === "asked" ? T("asked") : "@" + p.handle, small = make("small", { textContent: under }); if (under[0] === "@") small.dir = "ltr";
      li.dataset.handle = p.handle; li.append(make("span", { className: "dotted" }, avatar(p.name, p.face, null)), make("span", { className: "two" }, make("b", { textContent: called(p.name) }), small));
      const small2 = (pic, text, fn, cls = "") => { const b = make("button", { className: "bare " + cls, title: T(text), onclick: fn }, icon(pic)); b.setAttribute("aria-label", T(text)); return b; };
      if (p.state === "asks") { li.title = "@" + p.handle; li.append(small2("check", "accept", () => send("accept", p.uid), "yes"), small2("close", "refuse", () => send("drop", p.uid))); }
      else {
        if (p.state === "friend") { li.tabIndex = 0; li.onclick = (e) => { if (!e.target.closest("button")) talk(p.uid); }; li.onkeydown = (e) => { if (e.key === "Enter" && e.target === li) talk(p.uid); }; if (p.online) li.append(small2("call", "callHim", () => call({ name: p.name, face: p.face, uid: p.uid }), "callIt")); }
        const open = (x, y) => menu(called(p.name), [...deeds({ uid: p.uid, name: p.name, face: p.face, handle: p.handle }), ["copy", T("copyHandle"), async () => { await invoke("clipboard", { text: p.handle }); toast(T("handleCopied", p.handle)); }],
          p.state === "asked" ? ["close", T("unask"), () => send("drop", p.uid)] : ["bin", T("dropMate"), () => sure(T("dropTitle", called(p.name)), T("dropText"), T("remove"), () => send("drop", p.uid), true), true]], x, y);
        onHold(li, open);
        const d = make("button", { className: "dots", title: T("options"), onclick: () => { const r = d.getBoundingClientRect(); open(r.left, r.bottom + 4); } }, icon("dots")); d.setAttribute("aria-label", T("options")); li.append(d);
      }
      return li;
    }));
  }
  function hear(v) {
    now = v; const again = v.turn !== met && v.connected; if (again) met = v.turn; const at = letters().at(); if (!v.connected && !v.list.length) return paint();
    for (const p of v.list) if (p.state === "friend") letters().presence({ code: "@" + p.uid, last: { dm: p.last || 0 }, you: v.uid, ...(again ? { role: "" } : {}) });
    if (at?.code[0] === "@" && v.connected && !v.list.some((p) => "@" + p.uid === at.code && p.state === "friend")) letters().hide(); paint(); // no longer friends
  }
  function turn(to) { if (tab !== to) { tab = to; paint(); } tabbed(); }
  document.querySelector("[data-side=mates]").onclick = () => turn("mates");

  // ---- Adding someone ----
  async function ask(handle) {
    const r = await send("ask", handle); if (!r.ok) { toast(T(WHY[r.why] || "signSilent")); return r; }
    toast(T(r.friends ? "nowFriends" : "askSent", called(r.name))); return r;
  }
  ask.knows = (handle) => now.list.some((p) => p.handle === handle);
  $("addMate").onclick = () => { $("mateHandle").value = ""; $("mateNote").textContent = ""; $("mateBox").showModal(); $("mateHandle").focus(); };
  $("mateForm").onsubmit = async (e) => {
    e.preventDefault(); const h = plain($("mateHandle").value); if (!proper(h)) { $("mateNote").textContent = T("handleBad"); return; }
    $("mateGo").disabled = true; const r = await send("ask", h); $("mateGo").disabled = false;
    if (!r.ok) { $("mateNote").textContent = T(WHY[r.why] || "signSilent"); return; }
    $("mateBox").close(); toast(T(r.friends ? "nowFriends" : "askSent", called(r.name)));
  };

  // ---- The username ----
  // Tells while one writes whether it can be had. Nothing is taken until it is saved.
  function watch(field, note) {
    let wait; $(field).oninput = () => {
      clearTimeout(wait); const h = plain($(field).value), say = (key, cls) => { $(note).textContent = T(key); $(note).className = cls; };
      if ($(field).value !== h) $(field).value = h; $("helloWrong").textContent = "";
      if (h.length < 3) return say("handleRule", ""); if (!proper(h)) return say("handleBad", "bad"); if (h === settings().handle) return say("handleRule", "");
      say("handleRule", ""); wait = setTimeout(async () => { const r = await send("free", h); if (plain($(field).value) === h && r.why !== "silent") say(r.ok ? "handleFree" : "handleTaken", r.ok ? "good" : "bad"); }, 350);
    };
  }
  watch("helloHandle", "handleNote"); watch("myHandle", "myHandleNote");
  // Returns what is wrong, or nothing.
  async function setHandle(text) { const h = plain(text); if (!proper(h)) return T("handleBad"); const r = await send("handle", h); return r.ok ? "" : T(WHY[r.why] || "signSilent"); }
  $("handleSave").onclick = async () => { const wrong = await setHandle($("myHandle").value); $("myHandleNote").className = wrong ? "bad" : ""; $("myHandleNote").textContent = wrong || T("handleRule"); if (!wrong) { await renderHome(); toast(T("handleSaved", settings().handle)); } };
  $("myHandle").onkeydown = (e) => { if (e.key === "Enter") $("handleSave").click(); };

  // ---- Google ----
  async function look() { google = await invoke("google_ready"); paint(); if (google === false && !settings().signed && !$("signIn").hidden && document.body.dataset.view === "hello") { stored("noAccount", "1"); enterHello(true); } }
  function busy(on) { trying = on; for (const b of all(".google")) b.hidden = on; for (const w of all(".signWait")) w.hidden = !on; $("noAccount").hidden = on; }
  async function signIn() {
    if (trying) return; if (inRoom()) return toast(T("keyLeave"));
    for (const n of all(".signNote")) n.textContent = ""; busy(true);
    try { await invoke("google_in"); stored("noAccount", ""); $("helloName").value = ""; await renderHome(); started(); if (!enterHello()) { $("settings").close(); toast(T("welcomeBack", called(settings().name))); } else $("settings").close(); }
    catch (e) { if (e !== "stopped") for (const n of all(".signNote")) n.textContent = T({ silent: "signSilent", off: "signOff", late: "signLate", room: "keyLeave" }[e] || "signNo"); }
    busy(false);
  }
  for (const b of all(".google")) b.onclick = signIn;
  for (const b of all(".signStop")) b.onclick = () => invoke("google_stop");
  $("signOut").onclick = () => { if (inRoom()) return toast(T("keyLeave")); sure(T("signOutTitle"), T("signOutText"), T("signOut"), async () => {
    try { await invoke("google_out"); } catch { return toast(T("signOutSilent")); }
    now = { handle: "", list: [], connected: false, turn: 0 }; if (letters().at()?.code[0] === "@") letters().hide(); $("settings").close(); $("helloName").value = $("helloHandle").value = ""; tab = "rooms"; await renderHome(); started(); enterHello();
  }); };
  return { find: (uid, handle) => now.list.find((p) => (uid && p.uid === uid) || (handle && p.handle === handle)), uid: () => now.uid || "", quiet: () => !!now.quiet, accept: (uid) => send("accept", uid), write: (uid) => { turn("mates"); talk(uid); }, turn, hear, paint, ask, setHandle, look, google: () => google };
}
