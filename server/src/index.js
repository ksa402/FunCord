// Introduces people to each other by relaying opaque end-to-end encrypted blobs. Names and codes never reach
// this server. Video and sound go directly between the computers; only where a network forbids that do they pass
// through `Relay`, still encrypted with keys this server never sees.
import { DurableObject } from "cloudflare:workers";
import { People, signIn } from "./people.js";
export { People };

const PROTOCOL = "shoof1";
const MAX_VIEWERS = 24;
const MAX_MESSAGE = 64 * 1024;
const MAX_MESSAGES_PER_MINUTE = 600;
const ROOM_TTL = 90 * 24 * 3600 * 1000;

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/health") return new Response("ok");
    if (["/sign-in", "/signed-in"].includes(url.pathname)) {
      const { success } = await env.LIMITER.limit({ key: "in:" + (request.headers.get("CF-Connecting-IP") || "unknown") });
      return success ? signIn(request, env, url) : new Response("slow down", { status: 429 });
    }
    const match = url.pathname.match(/^\/(room)\/([0-9a-f]{64})\/(host|viewer)$/)
      || url.pathname.match(/^\/(party)\/([0-9a-f]{64})\/([0-9a-f]{32})$/)
      || url.pathname.match(/^\/(peek)\/([0-9a-f]{64})\/([0-9a-f]{32})$/)
      || url.pathname.match(/^\/(relay)\/([0-9a-f]{64})\/([ab])$/)
      || url.pathname.match(/^\/(vault)\/([0-9a-f]{64})$/)
      || url.pathname.match(/^\/(people)$/);
    if (!match) return new Response("not found", { status: 404 });
    if (request.headers.get("Upgrade") !== "websocket") return new Response("websocket only", { status: 426 });
    const ip = request.headers.get("CF-Connecting-IP") || "local";
    const { success } = await env.LIMITER.limit({ key: ip });
    if (!success) return new Response("slow down", { status: 429 });
    const kind = { room: env.ROOMS, party: env.PARTIES, peek: env.PARTIES, relay: env.RELAYS, vault: env.VAULTS, people: env.PEOPLE }[match[1]];
    return kind.get(kind.idFromName(match[2] || "all")).fetch(request);
  },
};

async function sha256(text) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function accept(client) {
  return new Response(null, { status: 101, webSocket: client, headers: { "Sec-WebSocket-Protocol": PROTOCOL } });
}
// Accept, then close with a code: browsers hide HTTP status codes from failed WebSocket handshakes.
function reject(code, reason) {
  const [client, server] = Object.values(new WebSocketPair());
  server.accept();
  server.close(code, reason);
  return accept(client);
}
const speaks = (request) => (request.headers.get("Sec-WebSocket-Protocol") || "").split(",")[0].trim() === PROTOCOL;

// What the program calls a server: a few people and one or more rooms. Everyone is in one room at a time, hears only
// that one, and goes from one to another freely. Members choose their own random id, so a brief reconnection keeps it.
// Those who have the server saved watch from outside (/peek) and see who is in which room. Names travel sealed: only
// holders of the code read them.
//
// The first to enter owns it and may appoint admins; both may make, name and remove rooms, carry people from one to
// another, silence them, send them out or ban them. A person is known by the hash of a secret made for this server
// only, a computer by a mark made for this server only. Versions before 3.4 know of one room: the first.
//
// Text: every room has a chat of its own, and `chats` are places with nothing but one. Messages come sealed like the
// names, are kept for good, and are told to everyone who has the program open. Versions before 3.6 hear nothing of them.
//
// Members: whoever saved the server is on its list, by the same sealed card, until they leave it, are banned, or an
// admin takes them off. One member may ring another who has the program open; what the ringing says is sealed too.
const MAX_MEMBERS = 100, MAX_IN_ROOM = 25, MAX_ROOMS = 50;
const MAX_WATCHERS = 200, MAX_CARD = 800, MAX_BANS = 200;
const PARTY_TTL = 365 * 24 * 3600 * 1000;
const MAX_CHAT = 9_000, CHAT_PAGE = 50, CHATS_PER_DAY = 50_000, CHAT_SHARE = 5; // writes are counted for the whole account, a few at a time
const RETURN = 20_000; // how long an empty room waits for the last one, whose connection broke
const NOBODY = () => ({ owner: "", admins: [], bans: [], mutes: [], name: "", icon: "", rooms: [{ id: "main", d: "" }], chats: [{ id: "chat", d: "" }] }); // the name is sealed, like everyone's
const MAX_LIST = 500, SEEN_AGAIN = 3600_000, RINGS_PER_MINUTE = 30;
const HEX64 = /^[0-9a-f]{64}$/, sealed = (d) => (typeof d === "string" && d.length <= MAX_CARD ? d : "");
export class Party extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
    ctx.blockConcurrencyWhile(async () => { this.room = { ...NOBODY(), ...(await ctx.storage.get("room")) }; });
    this.last = new Map(); this.heard = []; this.paid = 0;
  }
  // ---- Text ----
  sql(q, ...a) {
    if (!this.table) { this.ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS chat (at TEXT, n INTEGER, pid TEXT, d TEXT, PRIMARY KEY (at, n)) WITHOUT ROWID"); this.ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS members (pid TEXT PRIMARY KEY, d TEXT, seen INTEGER) WITHOUT ROWID"); this.table = true; }
    return this.ctx.storage.sql.exec(q, ...a);
  }
  // A message's number is the time it came, so numbers only grow and need no second list.
  newest(at) { if (!this.last.has(at)) this.last.set(at, this.sql("SELECT n FROM chat WHERE at = ? ORDER BY n DESC LIMIT 1", at).toArray()[0]?.n || 0); return this.last.get(at); }
  async chat(ws, from, m) {
    if (![...this.room.rooms, ...this.room.chats].some((r) => r.id === m.at)) return;
    const tell = (v) => { const text = JSON.stringify(v); for (const x of this.open("watch")) x.send(text); }, at = m.at;
    if (m.t === "chat-get") {
      const before = Number.isSafeInteger(m.before) ? m.before : Number.MAX_SAFE_INTEGER, list = this.sql("SELECT n, pid, d FROM chat WHERE at = ? AND n < ? ORDER BY n DESC LIMIT ?", at, before, CHAT_PAGE + 1).toArray();
      ws.send(JSON.stringify({ t: "chat-log", at, before: m.before, more: list.length > CHAT_PAGE, list: list.slice(0, CHAT_PAGE).reverse() }));
    } else if (m.t === "chat-send") {
      const k = typeof m.k === "string" ? m.k.slice(0, 40) : "", key = from.pid + k, again = k && this.heard.find((h) => h.key === key);
      if (again) return ws.send(JSON.stringify(again.told)); // sent twice, because the answer to the first was lost
      if (typeof m.d !== "string" || !m.d || m.d.length > MAX_CHAT) return;
      const now = Date.now(); from.chats = (from.chats || []).filter((t) => t > now - 10_000);
      if (from.chats.length >= 12) return ws.send(JSON.stringify({ t: "chat-no", at, k, why: "fast" }));
      from.chats.push(now); ws.serializeAttachment(from);
      if (!this.paid) { if (!(await this.env.BUDGET.get(this.env.BUDGET.idFromName("chat")).spend(CHAT_SHARE, CHATS_PER_DAY))) return ws.send(JSON.stringify({ t: "chat-no", at, k, why: "day" })); this.paid += CHAT_SHARE; }
      this.paid--; const n = Math.max(now, this.newest(at) + 1); this.sql("INSERT INTO chat (at, n, pid, d) VALUES (?, ?, ?, ?)", at, n, from.pid, m.d); this.last.set(at, n);
      const told = { t: "chat", at, k, n, pid: from.pid, d: m.d }; if (k) this.heard = [...this.heard.slice(-60), { key, told }]; tell(told);
    } else if (m.t === "chat-drop" && Number.isSafeInteger(m.n)) {
      const one = this.sql("SELECT pid FROM chat WHERE at = ? AND n = ?", at, m.n).toArray()[0]; if (!one || (one.pid !== from.pid && !this.role(from.pid))) return;
      this.sql("DELETE FROM chat WHERE at = ? AND n = ?", at, m.n); this.heard = this.heard.filter((h) => h.told.n !== m.n || h.told.at !== at); this.last.delete(at); tell({ t: "chat-gone", at, n: m.n });
    }
  }
  // ---- Who belongs to the server, also while they are away ----
  list() { return this.sql("SELECT pid, d FROM members ORDER BY seen DESC LIMIT ?", MAX_LIST).toArray(); }
  tellWatchers(v, except) { const text = JSON.stringify(v); for (const x of this.open("watch", except)) x.send(text); }
  // Written when somebody is new, changed what they show, or was not written down for an hour: every write is counted.
  belongs(pid, d, changed) {
    const now = Date.now(), old = this.sql("SELECT seen FROM members WHERE pid = ?", pid).toArray()[0]; if (old && !changed && old.seen > now - SEEN_AGAIN) return;
    this.sql("INSERT OR REPLACE INTO members (pid, d, seen) VALUES (?, ?, ?)", pid, d, now);
    if (!old) this.sql("DELETE FROM members WHERE pid IN (SELECT pid FROM members ORDER BY seen DESC LIMIT -1 OFFSET ?)", MAX_LIST);
    this.tellWatchers({ t: "member", pid, d });
  }
  offList(pid) { if (this.sql("DELETE FROM members WHERE pid = ? RETURNING pid", pid).toArray().length) this.tellWatchers({ t: "member-gone", pid }); }
  ring(ws, from, m) {
    const now = Date.now(); from.rings = (from.rings || []).filter((t) => t > now - 60_000); if (from.rings.length >= RINGS_PER_MINUTE) return;
    from.rings.push(now); ws.serializeAttachment(from); if (!/^[0-9a-f]{32}$/.test(m.pid) || typeof m.d !== "string" || m.d.length > 2000) return;
    const there = this.open("watch", ws).filter((x) => x.deserializeAttachment().pid === m.pid); for (const x of there) x.send(JSON.stringify({ t: "ring", from: from.pid, d: m.d }));
    if (!there.length) ws.send(JSON.stringify({ t: "ring", from: m.pid, away: true }));
  }
  // ---- Since when somebody is in a room: everyone inside carries it, so it ends with the last of them ----
  since(at, list) { const all = list.map((ws) => ws.deserializeAttachment()).filter((a) => a.at === at && a.since).map((a) => a.since); return all.length ? Math.min(...all) : 0; }
  open(tag, except) {
    return this.ctx.getWebSockets(tag).filter((ws) => ws.readyState === WebSocket.OPEN && ws !== except);
  }
  // `at`: only those in this room.
  members(except, at) { const all = this.open("in", except); return at === undefined ? all : all.filter((ws) => ws.deserializeAttachment().at === at); }
  role(pid) { return !pid ? "" : pid === this.room.owner ? "owner" : this.room.admins.some((a) => a.pid === pid) ? "admin" : ""; }
  banned(pid, mark) {
    if (this.role(pid)) return false;
    // Versions that do not say who they are could be anyone, so they stay out of a room that bans.
    return !pid ? this.room.bans.length > 0 : this.room.bans.some((b) => b.pid === pid || (mark && b.mark === mark));
  }
  roles(pid) {
    const { owner, admins, bans, mutes, name, rooms } = this.room;
    return { owner, admins, mutes, name, rooms, bans: this.role(pid) ? bans.map(({ pid, d }) => ({ pid, d })) : [] };
  }
  async fetch(request) {
    if (!speaks(request)) return new Response("bad protocol", { status: 400 });
    const url = new URL(request.url), [, path, , id] = url.pathname.split("/"), watching = path === "peek";
    const [, token, mark] = (request.headers.get("Sec-WebSocket-Protocol") || "").split(",").map((x) => x.trim());
    const known = HEX64.test(token || ""), pid = known ? (await sha256(token)).slice(0, 32) : "";
    const who = { id, pid, mark: known && HEX64.test(mark || "") ? mark : "", card: "", at: "", windowStart: Date.now(), count: 0 };
    if (watching && !known) return reject(4003, "unauthorized");
    if (this.banned(pid, who.mark)) {
      const [client, server] = Object.values(new WebSocketPair());
      server.accept(); server.send(JSON.stringify({ t: "removed", ban: true })); server.close(4010, "banned");
      return accept(client);
    }
    const old = this.ctx.getWebSockets(id), tag = watching ? "watch" : "in", others = this.open(tag).filter((ws) => !old.includes(ws));
    if (!watching) {
      const known = (at) => this.room.rooms.some((r) => r.id === at) && at, before = old.map((ws) => ws.deserializeAttachment().at).at(-1);
      who.at = known(url.searchParams.get("at")) || known(before) || this.room.rooms[0].id;
    }
    const left = !watching && pid && !this.since(who.at, [...old, ...others]) && (await this.ctx.storage.get("left"));
    if (!watching) who.since = this.since(who.at, [...old, ...others]) || (left && left.at === who.at && left.pid === pid && left.t > Date.now() - RETURN ? left.since : Date.now());
    const beside = others.filter((ws) => ws.deserializeAttachment().at === who.at);
    if (others.length >= (watching ? MAX_WATCHERS : MAX_MEMBERS) || (!watching && beside.length >= MAX_IN_ROOM)) return reject(4008, "full");
    const [client, server] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server, [id, tag]);
    server.serializeAttachment(who);
    for (const ws of old) ws.close(4001, "replaced");
    if (watching) {
      this.hello(server, pid);
      server.send(this.inside());
      server.send(JSON.stringify({ t: "members", list: this.list() }));
      return accept(client);
    }
    if (pid && !this.room.owner) { this.room.owner = pid; await this.save(); }
    await this.ctx.storage.setAlarm(Date.now() + PARTY_TTL);
    this.welcome(server, who, beside);
    this.news();
    return accept(client);
  }
  hello(ws, pid) { ws.send(JSON.stringify({ t: "hello", you: pid, role: this.role(pid) })); }
  welcome(ws, { id, pid, at }, beside, moved) {
    const people = beside.map((ws) => { const a = ws.deserializeAttachment(); return { id: a.id, pid: a.pid }; });
    ws.send(JSON.stringify({ t: "welcome", ids: people.map((p) => p.id), people, you: pid, at, moved, ...this.roles(pid) }));
    for (const other of beside) other.send(JSON.stringify({ t: "join", id, pid }));
  }
  // From one room to another, without leaving the server. Says whether there was a place.
  place(ws, at, always) {
    const who = ws.deserializeAttachment(); if (who.at === at || !this.room.rooms.some((r) => r.id === at)) return true;
    const beside = this.members(ws, at); if (beside.length >= MAX_IN_ROOM && !always) return false;
    for (const other of this.members(ws, who.at)) other.send(JSON.stringify({ t: "leave", id: who.id, removed: true }));
    who.at = at; who.since = this.since(at, beside) || Date.now(); ws.serializeAttachment(who); this.welcome(ws, who, beside, true);
    return true;
  }
  save() { return this.ctx.storage.put("room", this.room); }
  // What those outside see: who is in, and who else has the program open.
  inside(except) {
    const list = (tag) => this.open(tag, except).map((ws) => { const { pid, card, at } = ws.deserializeAttachment(); return { pid, d: card, at }; });
    const inside = this.members(except), rooms = this.room.rooms.map((r) => ({ ...r, since: this.since(r.id, inside) })), last = {};
    for (const { id } of [...rooms, ...this.room.chats]) last[id] = this.newest(id);
    return JSON.stringify({ t: "inside", name: this.room.name, icon: this.room.icon || "", rooms, chats: this.room.chats, last, now: Date.now(), people: list("in"), online: list("watch") });
  }
  news(except) {
    const watchers = this.open("watch", except); if (!watchers.length) return;
    const text = this.inside(except);
    for (const ws of watchers) ws.send(text);
  }
  tellRoles() { for (const ws of this.members()) ws.send(JSON.stringify({ t: "roles", ...this.roles(ws.deserializeAttachment().pid) })); }
  // Commands about people. The owner may do everything, admins may remove those who are neither.
  async command(from, m, ws) {
    if (m.t === "go") { if (!this.place(ws, m.at)) ws.send(JSON.stringify({ t: "full" })); return this.news(); }
    const mine = this.role(from.pid); if (!mine) return;
    const everyone = this.members().map((ws) => ws.deserializeAttachment());
    const target = everyone.find((a) => a.id === m.id) || (typeof m.pid === "string" && m.pid && everyone.find((a) => a.pid === m.pid)) || null;
    const pid = target ? target.pid : typeof m.pid === "string" ? m.pid : "";
    if (m.t === "kick" && target) {
      const theirs = this.role(pid);
      if (target.id === from.id || theirs === "owner" || (theirs && mine !== "owner")) return;
      if (m.ban) {
        const key = pid || "old-" + target.id;
        this.room.admins = this.room.admins.filter((a) => a.pid !== pid);
        this.room.bans = [...this.room.bans.filter((b) => b.pid !== key), { pid: key, mark: target.mark, d: sealed(m.d) }].slice(-MAX_BANS);
        await this.save();
      }
      for (const ws of [...this.members(), ...(m.ban ? this.open("watch") : [])]) {
        const a = ws.deserializeAttachment();
        if (a.id !== target.id && !(pid && a.pid === pid) && !(m.ban && this.banned(a.pid, a.mark))) continue;
        ws.send(JSON.stringify({ t: "removed", ban: !!m.ban })); ws.close(4010, "removed");
        for (const other of this.members(ws, a.at)) other.send(JSON.stringify({ t: "leave", id: a.id, removed: true }));
      }
      if (m.ban) { this.tellRoles(); if (pid) this.offList(pid); }
      this.news();
    } else if (m.t === "mute") {
      // Sound goes from one computer to the other, so it is the others' programs that stop playing this person.
      const theirs = this.role(pid);
      if (!/^[0-9a-f]{32}$/.test(pid) || pid === from.pid || theirs === "owner" || (theirs && mine !== "owner")) return;
      this.room.mutes = this.room.mutes.filter((x) => x.pid !== pid);
      if (m.on && target) this.room.mutes = [...this.room.mutes, { pid, d: sealed(m.d) }].slice(-MAX_BANS);
      await this.save(); this.tellRoles();
    } else if (m.t === "move" && target) {
      const theirs = this.role(pid); if (target.id !== from.id && (theirs === "owner" || (theirs && mine !== "owner"))) return;
      const place = this.members().find((x) => x.deserializeAttachment().id === target.id);
      if (!this.place(place, m.at)) ws.send(JSON.stringify({ t: "full" })); this.news();
    } else if (m.t === "room-add" && sealed(m.d) && this.room[m.chat ? "chats" : "rooms"].length < MAX_ROOMS) {
      const kind = m.chat ? "chats" : "rooms"; this.room[kind] = [...this.room[kind], { id: crypto.randomUUID().slice(0, 8), d: sealed(m.d) }]; await this.save(); this.tellRoles(); this.news();
    } else if (m.t === "room-name" && sealed(m.d)) {
      for (const kind of ["rooms", "chats"]) this.room[kind] = this.room[kind].map((r) => (r.id === m.at ? { ...r, d: sealed(m.d) } : r)); await this.save(); this.tellRoles(); this.news();
    } else if (m.t === "room-drop" && this.room.chats.some((r) => r.id === m.at)) {
      this.room.chats = this.room.chats.filter((r) => r.id !== m.at); await this.save(); this.forgetChat(m.at); this.news();
    } else if (m.t === "room-drop" && this.room.rooms.length > 1 && this.room.rooms.some((r) => r.id === m.at)) {
      this.room.rooms = this.room.rooms.filter((r) => r.id !== m.at); await this.save(); this.forgetChat(m.at);
      for (const inside of this.members(null, m.at)) this.place(inside, this.room.rooms[0].id, true);
      this.tellRoles(); this.news();
    } else if (m.t === "room-order" && Array.isArray(m.ids)) {
      const kind = this.room.chats.some((r) => r.id === m.ids[0]) ? "chats" : "rooms", next = [...new Set(m.ids)].map((id) => this.room[kind].find((r) => r.id === id)).filter(Boolean); // every room, once
      if (next.length === this.room[kind].length && m.ids.length === next.length) { this.room[kind] = next; await this.save(); this.tellRoles(); this.news(); }
    } else if (m.t === "icon" && sealed(m.d)) {
      this.room.icon = sealed(m.d); await this.save(); this.news(); // where the picture is kept, sealed; the picture itself is in a Vault
    } else if (m.t === "name" && sealed(m.d)) {
      this.room.name = sealed(m.d); await this.save(); this.tellRoles(); this.news();
    } else if (m.t === "unban") {
      this.room.bans = this.room.bans.filter((b) => b.pid !== pid); await this.save(); this.tellRoles();
    } else if (m.t === "admin" && mine === "owner" && /^[0-9a-f]{32}$/.test(pid) && pid !== this.room.owner) {
      this.room.admins = this.room.admins.filter((a) => a.pid !== pid);
      // Also one who is not in a room but has the program open.
      if (m.on && (target || this.open("watch").some((x) => x.deserializeAttachment().pid === pid))) this.room.admins.push({ pid, d: sealed(m.d) });
      await this.save(); this.tellRoles();
      for (const x of this.open("watch")) if (x.deserializeAttachment().pid === pid) this.hello(x, pid);
    }
  }
  forgetChat(at) { this.sql("DELETE FROM chat WHERE at = ?", at); this.last.delete(at); }
  async webSocketMessage(ws, raw) {
    const from = ws.deserializeAttachment(), now = Date.now();
    if (now - from.windowStart > 60000) { from.windowStart = now; from.count = 0; }
    from.count++;
    ws.serializeAttachment(from);
    if (typeof raw !== "string" || raw.length > MAX_MESSAGE || from.count > 4000) return ws.close(4009, "limit");
    let m;
    try { m = JSON.parse(raw); } catch { return ws.close(4000, "bad message"); }
    if (m?.t === "card") {
      if (from.card === sealed(m.d)) return;
      const first = !from.card; from.card = sealed(m.d); ws.serializeAttachment(from);
      if (from.pid && from.card && !from.left && this.ctx.getTags(ws).includes("watch")) this.belongs(from.pid, from.card, !first);
      return this.news();
    }
    if (this.ctx.getTags(ws).includes("watch") && ["chat-get", "chat-send", "chat-drop"].includes(m?.t)) return this.chat(ws, from, m);
    if (this.ctx.getTags(ws).includes("watch") && m?.t === "ring") return this.ring(ws, from, m);
    if (this.ctx.getTags(ws).includes("watch") && m?.t === "member-drop") { // oneself, or by an admin somebody who is no admin
      const pid = m.pid === undefined ? from.pid : m.pid; if (typeof pid !== "string" || (pid !== from.pid && (!this.role(from.pid) || this.role(pid)))) return;
      if (pid === from.pid) { from.left = true; ws.serializeAttachment(from); } return this.offList(pid);
    }
    // From outside, admins may arrange the rooms and carry people between them.
    if (this.ctx.getTags(ws).includes("watch") && !["move", "room-add", "room-name", "room-drop", "room-order", "icon", "name"].includes(m?.t)) return;
    if (typeof m?.t === "string") return this.command(from, m, ws);
    if (typeof m?.to !== "string" || typeof m.d !== "string" || !/^[0-9a-f]{32}$/.test(m.to)) return;
    for (const target of this.open(m.to)) if (target.deserializeAttachment().at === from.at) target.send(JSON.stringify({ t: "sig", from: from.id, d: m.d }));
  }
  gone(ws, broke) {
    const { id, at, pid, since } = ws.deserializeAttachment();
    if (this.open(id, ws).length) return;
    if (broke && pid && since && this.ctx.getTags(ws).includes("in") && !this.members(ws, at).length) this.ctx.storage.put("left", { at, pid, since, t: Date.now() });
    if (this.ctx.getTags(ws).includes("in")) for (const other of this.members(ws, at)) other.send(JSON.stringify({ t: "leave", id }));
    this.news(ws);
  }
  webSocketClose(ws, code) {
    try { ws.close(code === 1005 || code === 1006 ? 1000 : code); } catch {}
    this.gone(ws, code === 1006);
  }
  webSocketError(ws) { this.gone(ws, true); }
  async alarm() {
    if (this.ctx.getWebSockets().length) return this.ctx.storage.setAlarm(Date.now() + PARTY_TTL);
    if (this.sql("SELECT n FROM chat LIMIT 1").toArray().length) return; // what was written is kept for good
    await this.ctx.storage.deleteAll(); this.room = NOBODY(); this.table = false; this.last.clear();
  }
}

// The last resort for two computers whose networks allow no direct path: passes their packets on, unread.
// Everyone shares the account's free daily allowance, and introductions must never run out, so relaying is capped.
const REPORT_EVERY = 500, MESSAGES_PER_DAY = 1_200_000;
export class Relay extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.count = 0;
  }
  async fetch(request) {
    if (!speaks(request)) return new Response("bad protocol", { status: 400 });
    if (!(await this.env.BUDGET.get(this.env.BUDGET.idFromName("day")).spend(0))) return reject(4013, "used up");
    const side = new URL(request.url).pathname.split("/")[3];
    for (const old of this.ctx.getWebSockets(side)) old.close(4001, "replaced");
    const [client, server] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server, [side]);
    server.serializeAttachment(side);
    return accept(client);
  }
  async webSocketMessage(ws, data) {
    if (typeof data === "string" || data.byteLength > 256 * 1024) return ws.close(4009, "limit");
    for (const other of this.ctx.getWebSockets(ws.deserializeAttachment() === "a" ? "b" : "a")) {
      if (other.readyState === WebSocket.OPEN) other.send(data);
    }
    if (++this.count % REPORT_EVERY === 0 && !(await this.env.BUDGET.get(this.env.BUDGET.idFromName("day")).spend(REPORT_EVERY))) {
      for (const x of this.ctx.getWebSockets()) x.close(4013, "used up");
    }
  }
  webSocketClose(ws, code) {
    try { ws.close(code === 1005 || code === 1006 ? 1000 : code); } catch {}
    if (code === 4001) return; // the same side came back
    for (const other of this.ctx.getWebSockets()) if (other !== ws) other.close(1000, "other side left");
  }
}

export class Budget extends DurableObject {
  async spend(messages, limit = MESSAGES_PER_DAY) {
    const day = new Date().toISOString().slice(0, 10);
    const now = (await this.ctx.storage.get("now")) || {};
    const used = (now.day === day ? now.used : 0) + messages;
    if (messages) await this.ctx.storage.put("now", { day, used });
    return used < limit;
  }
}

// Keeps one sealed thing: a profile picture, or someone's account (name, picture, rooms). Both its place and its key
// come from a secret that never reaches this server, so whoever knows the place was given the secret.
const MAX_KEPT = 60_000, KEPT_TTL = 400 * 24 * 3600 * 1000, WRITES_PER_DAY = 20_000;
export class Vault extends DurableObject {
  async fetch(request) {
    if (!speaks(request)) return new Response("bad protocol", { status: 400 });
    if (this.ctx.getWebSockets().length > 50) return reject(4008, "full");
    const [client, server] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server);
    return accept(client);
  }
  async webSocketMessage(ws, raw) {
    if (typeof raw !== "string" || raw.length > MAX_KEPT + 200) return ws.close(4009, "limit");
    if (raw === "ping") return ws.send("pong");
    let m; try { m = JSON.parse(raw); } catch { return ws.close(4000, "bad message"); }
    const kept = await this.ctx.storage.get("kept"), say = (v) => ws.send(JSON.stringify(v));
    // What is still looked at is kept on.
    if (m?.t === "get" && kept && (await this.ctx.storage.getAlarm()) < Date.now() + KEPT_TTL - 30 * 24 * 3600 * 1000) await this.ctx.storage.setAlarm(Date.now() + KEPT_TTL);
    if (m?.t === "get") return say({ t: "value", d: kept?.d ?? null, at: kept?.at ?? 0 });
    if (m?.t !== "put" || typeof m.d !== "string" || m.d.length > MAX_KEPT) return ws.close(4000, "bad message");
    // `once`: never changes after it was written. Otherwise the writer must have seen what it replaces.
    if (kept && m.once) { await this.ctx.storage.setAlarm(Date.now() + KEPT_TTL); return say({ t: "saved", at: kept.at }); }
    if (kept && kept.at !== m.seen) return say({ t: "newer", d: kept.d, at: kept.at });
    if (!(await this.env.BUDGET.get(this.env.BUDGET.idFromName("vault")).spend(1, WRITES_PER_DAY))) return say({ t: "busy" });
    const at = Math.max(Date.now(), (kept?.at ?? 0) + 1);
    await this.ctx.storage.put("kept", { d: m.d, at }); await this.ctx.storage.setAlarm(Date.now() + KEPT_TTL);
    say({ t: "saved", at });
  }
  webSocketClose(ws) { try { ws.close(1000); } catch {} }
  async alarm() { await this.ctx.storage.deleteAll(); }
}

export class Room extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
  }

  open(tag) {
    return this.ctx.getWebSockets(tag).filter((ws) => ws.readyState === WebSocket.OPEN);
  }

  async fetch(request) {
    const role = new URL(request.url).pathname.split("/")[3];
    const protocols = (request.headers.get("Sec-WebSocket-Protocol") || "").split(",").map((s) => s.trim());
    if (protocols[0] !== PROTOCOL) return new Response("bad protocol", { status: 400 });

    if (role === "host") {
      // First host claims the room; knowing the code alone is not enough to impersonate them later.
      const token = protocols[1] || "";
      if (!/^[0-9a-f]{64}$/.test(token)) return reject(4003, "unauthorized");
      const hash = await sha256(token);
      const owner = await this.ctx.storage.get("owner");
      if (owner && owner !== hash) return reject(4003, "unauthorized");
      if (!owner) await this.ctx.storage.put("owner", hash);
      await this.ctx.storage.setAlarm(Date.now() + ROOM_TTL);
      for (const old of this.open("host")) old.close(4001, "replaced");
    } else if (this.open("viewer").length >= MAX_VIEWERS) {
      return reject(4008, "full");
    }

    const id = crypto.randomUUID();
    const [client, server] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server, [role, id]);
    server.serializeAttachment({ role, id, windowStart: Date.now(), count: 0 });

    if (role === "host") {
      server.send(JSON.stringify({ t: "viewers", ids: this.open("viewer").map((ws) => ws.deserializeAttachment().id) }));
      this.broadcast("viewer", { t: "host", online: true });
    } else {
      server.send(JSON.stringify({ t: "welcome", id, online: this.open("host").length > 0 }));
      this.broadcast("host", { t: "join", id });
    }
    return accept(client);
  }

  broadcast(tag, message) {
    const text = JSON.stringify(message);
    for (const ws of this.open(tag)) ws.send(text);
  }

  webSocketMessage(ws, raw) {
    const from = ws.deserializeAttachment();
    const now = Date.now();
    if (now - from.windowStart > 60000) { from.windowStart = now; from.count = 0; }
    from.count++;
    ws.serializeAttachment(from);
    if (typeof raw !== "string" || raw.length > MAX_MESSAGE || from.count > MAX_MESSAGES_PER_MINUTE) {
      return ws.close(4009, "limit");
    }
    let message;
    try { message = JSON.parse(raw); } catch { return ws.close(4000, "bad message"); }
    if (from.role === "host") {
      if (typeof message?.to !== "string") return;
      const target = this.open("viewer").find((v) => v.deserializeAttachment().id === message.to);
      if (!target) return;
      if (message.t === "kick") target.close(4010, "rejected");
      else if (message.t === "sig" && typeof message.d === "string") target.send(JSON.stringify({ t: "sig", d: message.d }));
    } else if (message?.t === "sig" && typeof message.d === "string") {
      this.broadcast("host", { t: "sig", from: from.id, d: message.d });
    }
  }

  gone(ws) {
    const { role, id } = ws.deserializeAttachment();
    if (role === "viewer") this.broadcast("host", { t: "leave", id });
    // A replaced host must not announce "offline" while its successor is connected.
    else if (!this.open("host").some((h) => h !== ws)) this.broadcast("viewer", { t: "host", online: false });
  }
  webSocketClose(ws, code) {
    try { ws.close(code === 1005 || code === 1006 ? 1000 : code); } catch {}
    this.gone(ws);
  }
  webSocketError(ws) { this.gone(ws); }

  async alarm() {
    if (this.ctx.getWebSockets().length) return this.ctx.storage.setAlarm(Date.now() + ROOM_TTL);
    await this.ctx.storage.deleteAll();
  }
}
