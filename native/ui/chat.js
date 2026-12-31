// Text: one chat for every room, and places of a server that are nothing but one. What is written goes sealed through
// the engine to everybody in the server and stays there. This file shows one chat at a time; room.js says which.
import { t as T, called, lang } from "./i18n.js";
import { icon } from "./icons.js";
import { avatar } from "./faces.js";
import { onHold } from "./touch.js";
const PAGE_EDGE = 240, TOGETHER = 5 * 60_000, LATE = 8000;
export function chats({ invoke, $, toast, sounds: snd, menu, sure, mayManage, titleOf, changed, who, deeds }) {
  const make = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };
  const logs = new Map(), last = new Map(), mine = new Map(), drafts = new Map(), finger = matchMedia("(hover:none)"); let open = null; // { code, at }
  // A friend is a "server" of its own here, "@" and who they are, with one place in it. Their letters go another way.
  const friend = (code) => (code[0] === "@" ? code.slice(1) : "");
  const key = (code, at) => code + "|" + at, log = (code, at) => { const k = key(code, at); if (!logs.has(k)) logs.set(k, { list: [], sent: [], first: undefined, more: false, known: false, asked: 0 }); return logs.get(k); };

  // ---- What was read, on this device ----
  const reads = (code) => { try { return JSON.parse(localStorage.getItem("read:" + code)); } catch { return null; } };
  const unread = (code, at) => (last.get(code)?.[at] || 0) > (reads(code)?.[at] || 0);
  function read(code, at, n) { const r = reads(code) || {}; if ((r[at] || 0) >= n) return; r[at] = n; localStorage.setItem("read:" + code, JSON.stringify(r)); changed(); }
  const looking = () => !!open && !document.hidden && document.hasFocus() && !$("chat").hidden && !document.querySelector("dialog[open]");
  const atEnd = () => { const b = $("chatList"); return b.scrollHeight - b.scrollTop - b.clientHeight < 60; };
  function seen() { if (looking() && atEnd()) { const n = log(open.code, open.at).list.at(-1)?.n; if (n) read(open.code, open.at, n); $("chatNew").hidden = true; } }
  addEventListener("focus", seen); document.addEventListener("visibilitychange", seen);

  // ---- What the server says ----
  function presence({ code, last: now, you, role }) {
    if (you) mine.set(code, you);
    if (now) { if (!reads(code)) localStorage.setItem("read:" + code, JSON.stringify(now)); last.set(code, friend(code) ? { dm: Math.max(now.dm, last.get(code)?.dm || 0) } : now); } // seen for the first time: nothing before it is news
    // The connection came back: what was said meanwhile is fetched, and what never left is offered again.
    if (role !== undefined) { for (const [k, l] of logs) if (k.startsWith(code + "|")) l.known = false; if (open?.code === code) fetch(); }
  }
  function fetch(before) { const l = log(open.code, open.at); if (before && (l.asked > Date.now() - 4000 || !l.more)) return; l.asked = Date.now(); if (friend(open.code)) return void invoke("mate_letters", { uid: friend(open.code), before: before ?? null }).catch(() => {}); invoke("room_arrange", { code: open.code, what: { t: "chat-get", at: open.at, ...(before ? { before } : {}) } }); }
  function hear({ code, t, at, ...v }) {
    const l = log(code, at), here = open?.code === code && open.at === at, end = here && atEnd();
    if (t === "chat") {
      const own = v.m.pid === mine.get(code); if (own && v.k) l.sent = l.sent.filter((s) => s.k !== v.k); if (l.list.some((m) => m.n === v.m.n)) return here && draw(end);
      l.list.push(v.m); last.set(code, { ...last.get(code), [at]: Math.max(v.m.n, last.get(code)?.[at] || 0) }); if (own) read(code, at, v.m.n);
      if (here) { draw(end || own); if (!end && !own) $("chatNew").hidden = false; seen(); } if (friend(code) && !own && !(here && looking())) toast(T("letterFrom", called(v.m.name))); if (!own && !(here && looking())) snd?.play(friend(code) ? "letter" : "message"); changed();
    } else if (t === "chat-log") {
      const box = $("chatList"), from = box.scrollHeight - box.scrollTop;
      if (v.before) { const old = v.list.filter((m) => !l.list.some((x) => x.n === m.n)); l.list = [...old, ...l.list]; l.more = v.more; l.first = v.first ?? l.first; }
      else {
        // The newest page. If it does not reach what is already here, there would be a gap: then it begins again from this page.
        const joined = l.list.length && (!v.more || l.list.some((m) => m.n >= (v.first ?? 0))); const older = joined ? l.list.filter((m) => m.n < (v.first ?? Infinity)) : []; l.list = [...older, ...v.list];
        if (!older.length) { l.more = v.more; l.first = v.first; }
      }
      l.asked = 0; const was = l.known; l.known = true; if (!here) return;
      if (v.before) { draw(); box.scrollTop = box.scrollHeight - from; } else draw(!was || end); seen();
    } else if (t === "chat-gone") { l.list = l.list.filter((m) => m.n !== v.n); if (here) draw(end); }
    else if (t === "chat-no") { const s = l.sent.find((s) => s.k === v.k); if (s) fail(s, code, at); toast(T(v.why === "day" ? "chatFull" : "chatFast")); }
  }

  // ---- Writing ----
  const WHY = { friend: "letterFriend", old: "letterOld", quiet: "letterQuiet", fast: "chatFast", day: "chatFull" };
  async function post(s, code, at) {
    const r = await invoke("mate_write", { uid: friend(code), key: s.k, text: s.text }).catch(() => null); if (!r?.ok) { fail(s, code, at); return toast(T(WHY[r?.why] || "signSilent", titleOf(code, at).name)); }
    setTimeout(() => { const l = log(code, at); if (!l.sent.includes(s)) return; clearTimeout(s.wait); l.sent = l.sent.filter((x) => x !== s); if (open?.code === code) fetch(); }, 1500); // it was there already, and nobody says so twice
  }
  function send(s, code, at) { s.failed = false; clearTimeout(s.wait); s.wait = setTimeout(() => fail(s, code, at), LATE); if (friend(code)) return post(s, code, at); invoke("chat_send", { code, at, key: s.k, text: s.text }); }
  function fail(s, code, at) { if (!log(code, at).sent.includes(s)) return; clearTimeout(s.wait); s.failed = true; if (open?.code === code && open.at === at) draw(atEnd()); }
  function submit() {
    const text = $("chatText").value.trim(); if (!text || !open) return; const s = { k: crypto.randomUUID(), text, t: Date.now() };
    log(open.code, open.at).sent.push(s); $("chatText").value = ""; drafts.delete(key(open.code, open.at)); grow(); send(s, open.code, open.at); draw(true); $("chatText").focus();
  }
  const grow = () => { const e = $("chatText"); e.style.height = "auto"; e.style.height = Math.min(e.scrollHeight + 4, 160) + "px"; $("chatSend").disabled = !e.value.trim(); };
  $("chatText").oninput = () => { grow(); if (open) drafts.set(key(open.code, open.at), $("chatText").value); };
  $("chatText").onkeydown = (e) => {
    e.stopPropagation(); if (e.key === "Escape") { e.preventDefault(); return hide(); }
    if (e.key === "Enter" && !e.shiftKey && !finger.matches && !e.isComposing) { e.preventDefault(); submit(); } // on a phone Enter begins a new line, and the button sends
  };
  $("chatForm").onsubmit = (e) => { e.preventDefault(); submit(); }; $("chatSend").onpointerdown = (e) => e.preventDefault(); // the phone's keyboard stays open

  // ---- Drawing ----
  const clock = (n) => new Date(n).toLocaleTimeString(lang === "en" ? "en" : "ar-u-nu-latn", { hour: "numeric", minute: "2-digit" });
  function day(n) {
    const d = new Date(n), at = (x) => new Date(x).toDateString(); if (at(n) === at(Date.now())) return T("today"); if (at(n) === at(Date.now() - 86_400_000)) return T("yesterday");
    return d.toLocaleDateString(lang === "en" ? "en" : "ar-u-nu-latn-ca-gregory", { weekday: "long", day: "numeric", month: "long", ...(d.getFullYear() === new Date().getFullYear() ? {} : { year: "numeric" }) });
  }
  // Addresses of pages become links; everything else stays exactly what was typed.
  function words(text) {
    const e = make("div", { className: "say", dir: "auto" }); let from = 0;
    for (const m of text.matchAll(/https:\/\/[^\s<>"]+/g)) { const url = m[0].replace(/[.,;:!?)\]}'،؛؟]+$/, ""); if (!URL.canParse(url)) continue; e.append(text.slice(from, m.index), make("a", { href: url, textContent: url, dir: "ltr", rel: "noopener noreferrer", onclick: (x) => { x.preventDefault(); invoke("open_link", { url }); } })); from = m.index + url.length; }
    e.append(text.slice(from)); if (/^(\p{Extended_Pictographic}[\u{FE0F}\u{1F3FB}-\u{1F3FF}]?\u200D?){1,6}$/u.test(text.trim())) e.classList.add("large"); return e;
  }
  const options = (code, at, m) => {
    const own = m.pid === mine.get(code), list = [["copy", T("copyText"), async () => { await invoke("clipboard", { text: m.text }); toast(T("textCopied")); }]];
    if (own || mayManage(code)) list.push(["bin", T("dropText1"), () => { const go = () => (friend(code) ? invoke("mate_drop", { uid: friend(code), n: m.n }) : invoke("room_arrange", { code, what: { t: "chat-drop", at, n: m.n } })); if (own) go(); else sure(T("dropTextTitle", called(m.name)), T("dropTextText"), T("drop"), go, true); }, true]);
    return list;
  };
  const drawn = new Map(); let shown = "";
  function row(code, at, m, first) {
    const id = [m.n, first, lang].join(); if (drawn.has(id)) return drawn.get(id);
    const e = make("li", { className: "msg" + (first ? " first" : "") + (m.pid === mine.get(code) ? " own" : "") }), him = { name: m.name, face: m.face, ...(friend(code) ? { uid: m.pid } : { pid: m.pid, code }) }, ask = (x, y) => menu(called(m.name), options(code, at, m), x, y); e.dataset.n = m.n;
    const more = make("button", { className: "dots", title: T("options"), onclick: (x) => { const r = x.currentTarget.getBoundingClientRect(); ask(r.left, r.bottom + 4); } }, icon("dots")); more.setAttribute("aria-label", T("options"));
    const face = first && avatar(m.name, m.face, friend(code) ? null : code); if (face) { face.onclick = () => who(him); face.title = T("profile"); }
    e.append(first ? face : make("time", { textContent: clock(m.n), dir: "ltr" }), make("div", {}, ...(first ? [make("div", { className: "by" }, make("b", { textContent: called(m.name), dir: "auto", onclick: () => who(him) }), make("time", { textContent: clock(m.n), title: new Date(m.n).toLocaleString(lang) }))] : []), words(m.text)), more);
    // On somebody's picture or name: that person. Elsewhere: the message, unless a part of it was selected with the mouse.
    onHold(e, (x, y, on) => { if (on.closest(".av,.by b")) return menu(called(m.name), deeds(him), x, y); if (!finger.matches && (on.closest("a") || String(getSelection()))) return false; ask(x, y); });
    drawn.set(id, e); return e;
  }
  function draw(toEnd) {
    if (!open) return; const { code, at } = open, l = log(code, at), now = key(code, at) + lang, rows = []; if (shown !== now) { shown = now; drawn.clear(); }
    let old = null; if (l.more) rows.push(make("li", { className: "note", textContent: T("chatOlder") }));
    for (const m of l.list) {
      const newDay = !old || new Date(old.n).toDateString() !== new Date(m.n).toDateString(); if (newDay) { const k = "day" + new Date(m.n).toDateString(); if (!drawn.has(k)) drawn.set(k, make("li", { className: "day" }, make("span", { textContent: day(m.n) }))); rows.push(drawn.get(k)); }
      rows.push(row(code, at, m, newDay || old.pid !== m.pid || old.name !== m.name || m.n - old.n > TOGETHER)); old = m;
    }
    for (const s of l.sent) rows.push(make("li", { className: "msg own sent" + (s.failed ? " failed" : "") }, make("span"), make("div", {}, words(s.text), ...(s.failed ? [make("button", { className: "link", textContent: T("chatAgain"), onclick: () => { send(s, code, at); draw(true); } })] : []))));
    if (!l.list.length && !l.sent.length) rows.push(make("li", { className: "note", textContent: T(l.known ? "chatEmpty" : "connecting") }));
    // Only what differs is touched, so a selection and the place one reads at survive.
    const box = $("chatRows"); rows.forEach((r, i) => { if (box.children[i] !== r) box.insertBefore(r, box.children[i] || null); }); while (box.children.length > rows.length) box.lastChild.remove();
    if (toEnd) { $("chatList").scrollTop = $("chatList").scrollHeight; $("chatNew").hidden = true; }
  }
  let stick = true; $("chatList").onscroll = () => { if (!open) return; stick = atEnd(); seen(); if ($("chatList").scrollTop < PAGE_EDGE) { const l = log(open.code, open.at); if (l.more && l.first) fetch(l.first); } };
  $("chatNew").onclick = () => { draw(true); seen(); };
  new ResizeObserver(() => { if (open && stick) $("chatList").scrollTop = $("chatList").scrollHeight; }).observe($("chatList")); // the keyboard of a phone comes and goes

  // ---- Opening and closing ----
  function titled() { if (!open) return; const { name, room, mate } = titleOf(open.code, open.at); $("chatName").textContent = name; $("chatIcon").replaceChildren(icon(mate ? "user" : room ? "chat" : "hash")); $("chatText").placeholder = T(mate ? "letterWrite" : "chatWrite", name); $("chatText").setAttribute("aria-label", $("chatText").placeholder); }
  function show(code, at) {
    if (open?.code === code && open.at === at) return;
    open = { code, at }; stick = true; if (friend(code)) toast.away(); // what it said is in front of them now
    $("chat").hidden = false; document.body.classList.add("chatting"); $("chatNew").hidden = true; $("chatText").value = drafts.get(key(code, at)) || ""; titled(); grow(); draw(true); fetch(); changed(); if (!finger.matches) $("chatText").focus();
  }
  function hide() { if (!open) return; open = null; $("chat").hidden = true; document.body.classList.remove("chatting"); $("chatText").blur(); changed(); }
  $("chatClose").onclick = hide;
  return { presence, hear, unread, show, hide, titled, at: () => open, is: (code, at) => open?.code === code && open.at === at, any: (code) => Object.keys(last.get(code) || {}).filter((at) => unread(code, at)), written: (code, at) => !!last.get(code)?.[at], reword: () => { titled(); draw(); }, forget(code) { if (open?.code === code) hide(); for (const k of [...logs.keys()]) if (k.startsWith(code + "|")) logs.delete(k); last.delete(code); localStorage.removeItem("read:" + code); } };
}
