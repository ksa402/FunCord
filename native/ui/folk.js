// Who somebody is: the profile that opens from any picture, and everybody who belongs to a server.
import { t as T, called } from "./i18n.js";
import { icon } from "./icons.js";
import { avatar } from "./faces.js";
import { onHold } from "./touch.js";
export function folk({ invoke, $, toast, sure, settings, room, friends, call, openSettings }) {
  const make = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };
  let shown = null, server = null, drawn = "";
  // Everything known about one person: from the server one sees them in, and from the friends one has.
  function know(p) {
    const at = p.code && p.pid ? room.member(p.code, p.pid) : null, handle = p.handle || at?.handle || "", mate = friends.find(p.uid, handle), self = p.self || (p.uid ? p.uid === friends.uid() : !!handle && handle === settings().handle) || (!!p.pid && p.pid === room.pidIn(p.code));
    const there = at ? room.reach(p.code, p.pid) : "", friend = mate?.state === "friend";
    return { ...p, name: at?.name || mate?.name || p.name, face: (friend && mate.face) || at?.face || p.face || "", faceCode: friend && mate.face ? null : p.code || null, handle, mate, friend, self, there, open: !!there || (friend && mate.online), to: friend && mate.online && mate.pub ? { uid: mate.uid } : there ? { code: p.code, pid: p.pid } : friend && mate.online ? { uid: mate.uid } : null };
  }
  const ring = (k) => call({ name: k.name, face: k.face, ...k.to });
  const write = (k) => { $("profileBox").close(); $("membersBox").close(); friends.write(k.mate.uid); };
  /// What a right click on somebody's picture offers.
  function deeds(p, less = false) {
    const k = know(p); return [["user", T("profile"), () => profile(p)], ...(k.self || less ? [] : [...(k.to ? [["call", T("callHim"), () => ring(k)]] : []), ...(k.friend ? [["chat", T("writeHim"), () => write(k)]] : k.handle && settings().handle && !k.mate ? [["invite", T("addMate"), () => friends.ask(k.handle)]] : [])])];
  }

  // ---- One person ----
  function profile(p) { shown = p; drawn = ""; paint(); if (!$("profileBox").open) $("profileBox").showModal(); }
  $("profileBox").addEventListener("close", () => { shown = null; });
  function paint() {
    if (shown) {
      const k = know(shown), b = (pic, text, fn, cls = "", off = false) => { const e = make("button", { className: cls, disabled: off, onclick: fn }, icon(pic), make("span", { textContent: text })); return e; };
      const key = JSON.stringify([k, document.documentElement.lang]); if (key !== drawn) {
        drawn = key; $("profileFace").replaceChildren(avatar(k.name, k.face, k.faceCode)); $("profileFace").classList.toggle("on", k.open || k.self); $("profileName").textContent = called(k.name); $("profileHandle").textContent = k.handle ? "@" + k.handle : ""; $("profileHandle").hidden = !k.handle;
        $("profileState").textContent = k.self ? T("profileYou") : [{ owner: T("owner"), admin: T("admin") }[shown.code && room.roleOf(shown.code, shown.pid)], k.friend && T("isMate"), T(k.there === "in" ? "isInRoom" : k.open ? "isOnline" : "isOffline")].filter(Boolean).join(" · ");
        $("profileDo").replaceChildren(...(k.self ? [b("pen", T("profileEdit"), () => { $("profileBox").close(); $("membersBox").close(); openSettings("profile"); })] : [
          b("call", T("callHim"), () => { $("profileBox").close(); $("membersBox").close(); ring(k); }, "primary", !k.to), ...(k.friend ? [b("chat", T("writeHim"), () => write(k))] : []),
          ...(k.friend || !settings().handle || !k.handle ? [] : k.mate?.state === "asks" ? [b("check", T("accept"), () => friends.accept(k.mate.uid))] : k.mate ? [b("invite", T("asked"), null, "", true)] : [b("invite", T("addMate"), () => friends.ask(k.handle))])]));
        const note = k.self ? "" : !k.to ? "callNeeds" : !settings().handle ? "mateNeedsYou" : !k.handle && !k.friend ? "mateNeedsHim" : !k.friend ? "writeNeeds" : ""; $("profileNote").textContent = note ? T(note) : ""; $("profileNote").hidden = !note;
      }
    }
    if (server) list();
  }
  const p0 = (k) => ({ name: k.name, face: k.face, handle: k.handle, pid: k.pid, code: k.code, uid: k.uid });

  // ---- Everybody ----
  function members(code) { server = code; $("membersList").dataset.key = ""; list(); if (!$("membersBox").open) $("membersBox").showModal(); }
  $("membersBox").addEventListener("close", () => { server = null; });
  function list() {
    const all = room.membersOf(server).map((m) => know({ ...m, code: server })), sort = (l) => l.sort((a, b) => called(a.name).localeCompare(called(b.name))), key = JSON.stringify([all, document.documentElement.lang, room.mayArrange(server)]); if ($("membersList").dataset.key === key) return; $("membersList").dataset.key = key;
    $("membersTitle").textContent = T("members"); $("membersCount").textContent = all.length;
    const groups = [["isInRoom", sort(all.filter((k) => k.there === "in"))], ["online", sort(all.filter((k) => k.there === "open"))], ["isOffline", sort(all.filter((k) => !k.there))]];
    $("membersList").replaceChildren(...groups.filter(([, l]) => l.length).flatMap(([title, l]) => [make("li", { className: "head" }, make("small", { textContent: `${T(title)} (${l.length})` })), ...l.map((k) => {
      const role = room.roleOf(server, k.pid), li = make("li", { className: "mate " + (k.there ? "on" : "away"), tabIndex: 0 }), under = make("small", { textContent: [k.self && T("you"), role && T(role), k.handle && "@" + k.handle].filter(Boolean).join(" · ") }); if (k.handle && !k.self && !role) under.dir = "ltr"; li.dataset.pid = k.pid;
      const open = (x, y) => room.actions(called(k.name), [...deeds({ ...p0(k) }), ...room.appoint(server, k), ...(!k.there && !k.self && !role && room.mayArrange(server) ? [["bin", T("memberDrop"), () => sure(T("memberDropTitle", called(k.name)), T("memberDropText"), T("remove"), () => invoke("room_arrange", { code: server, what: { t: "member-drop", pid: k.pid } }), true), true]] : [])], x, y);
      li.append(make("span", { className: "dotted" }, avatar(k.name, k.face, k.faceCode)), make("span", { className: "two" }, make("b", { textContent: called(k.name) }), under));
      if (!k.self && k.to) { const c = make("button", { className: "bare callIt", title: T("callHim"), onclick: () => { $("membersBox").close(); ring(k); } }, icon("call")); c.setAttribute("aria-label", T("callHim")); li.append(c); }
      const d = make("button", { className: "dots", title: T("options"), onclick: () => { const r = d.getBoundingClientRect(); open(r.left, r.bottom + 4); } }, icon("dots")); d.setAttribute("aria-label", T("options")); li.append(d);
      li.onclick = (e) => { if (!e.target.closest("button")) profile(p0(k)); }; li.onkeydown = (e) => { if (e.key === "Enter" && e.target === li) profile(p0(k)); }; return onHold(li, open);
    })]));
  }
  return { deeds, profile, members, paint };
}
