// Who people are: signing in with Google, one username each, friends, and which of them have the program open.
//
// Google is asked for nothing but a name and a picture, so no e-mail address ever reaches this server. Its own number
// for the person is kept only as a hash. Everything else a person has (rooms, settings) stays sealed in their Vault;
// kept here is the key to it, so that signing in with Google is enough on a new computer.
//
// Letters between two friends are sealed for the two of them before they come here, with keys that follow from the same
// account key. This server never opens them; whoever runs it and set out to could, since it keeps that key.
import { DurableObject } from "cloudflare:workers";

const PROTOCOL = "shoof1", HEX32 = /^[0-9a-f]{32}$/, HEX64 = /^[0-9a-f]{64}$/;
const FLOW = 10 * 60_000, SESSION = 400 * 24 * 3600_000, MAX_FRIENDS = 200, MAX_ASKED = 50, MAX_SOCKETS = 10;
const LETTER_PAGE = 50, MAX_LETTER = 9_000, LETTERS_PER_DAY = 50_000, LETTER_SHARE = 5, RINGS_PER_MINUTE = 30;
const FRIEND = 1, ASKED = 0, REFUSED = 2;
export const isHandle = (h) => typeof h === "string" && /^[a-z0-9](?:[a-z0-9]|[._](?![._])){1,18}[a-z0-9]$/.test(h);
const random = (n = 32) => [...crypto.getRandomValues(new Uint8Array(n))].map((b) => b.toString(16).padStart(2, "0")).join("");
const sha256 = async (text) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)))].map((b) => b.toString(16).padStart(2, "0")).join("");
const nameOf = (v) => [...String(v ?? "").replace(/[\p{Cc}\p{Cf}]/gu, "").trim()].slice(0, 32).join("");

// ---- The pages the browser goes through ----
const WORDS = {
  ar: { done: "تم الدخول", open: "ارجع لـ FunCord", back: "ارجع لـ FunCord، وتقدر تقفل هذي الصفحة.", fail: "ما كمل الدخول", again: "ارجع لـ FunCord وجرّب مرة ثانية.", off: "الدخول بحساب قوقل غير مفعّل على هذا الخادم." },
  en: { done: "You are signed in", open: "Back to FunCord", back: "Go back to FunCord. You can close this page.", fail: "Sign-in did not finish", again: "Go back to FunCord and try again.", off: "Google sign-in is not set up on this server." },
};
function page(lang, title, text, status = 200, link = "") {
  const w = WORDS[lang] || WORDS.ar, dir = lang === "en" ? "ltr" : "rtl";
  return new Response(`<!doctype html><html lang="${lang === "en" ? "en" : "ar"}" dir="${dir}"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>FunCord</title><style>body{margin:0;min-height:100vh;display:grid;place-content:center;text-align:center;background:#1f2126;color:#f1f2f4;font:18px/1.6 "Segoe UI",system-ui,sans-serif;padding:24px}h1{font-size:30px;margin:0 0 8px}p{margin:0;color:#a4a9b4}a{display:inline-block;margin-top:14px;padding:10px 26px;border-radius:14px;background:#ffc440;color:#2a1c00;font-weight:600;text-decoration:none}</style>${link && `<meta http-equiv="refresh" content="0;url=${link.replace("&", "&amp;")}">`}<h1>${w[title]}</h1><p>${link ? `<a href="${link.replace("&", "&amp;")}">${w[text]}</a>` : w[text]}</p></html>`,
    { status, headers: { "content-type": "text/html; charset=utf-8", "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'", "referrer-policy": "no-referrer", "cache-control": "no-store" } });
}
// Where a sign-in may return to besides the program itself: the site this server gives out, those its owner names in
// SITES ("https://one.example https://two.example"), and the Android app. Never an address that only the request names.
const APP = "funcord://signed-in";
export const isSite = (origin, env, own) => !!origin && (origin === own || String(env.SITES || "").split(/[\s,]+/).includes(origin));
function returnTo(web, env, own) {
  if (web === "app") return APP;
  try { const u = new URL(web); return isSite(u.origin, env, own) && !u.username ? u.origin + u.pathname : ""; } catch { return ""; }
}
const people = (env) => env.PEOPLE.get(env.PEOPLE.idFromName("all"));

export async function signIn(request, env, url) {
  const lang = url.searchParams.get("lang") === "en" ? "en" : "ar";
  if (url.pathname === "/signed-in" && request.method === "GET") return page(lang, "done", "back");
  if (!env.GOOGLE_CLIENT_ID) return page(lang, "fail", "off", 404);
  const back = `${url.origin}/signed-in`;
  if (url.pathname === "/sign-in" && request.method === "GET") {
    const port = +url.searchParams.get("port"), web = url.searchParams.has("web") ? returnTo(url.searchParams.get("web"), env, url.origin) : null, challenge = url.searchParams.get("challenge") || "", state = url.searchParams.get("state") || "";
    if (web === "" || (web === null && !(Number.isInteger(port) && port > 1023 && port < 65536)) || !HEX64.test(challenge) || !HEX32.test(state)) return page(lang, "fail", "again", 400);
    const { id, nonce } = await people(env).begin({ port, web: web || "", challenge, state, lang });
    const to = new URL(env.GOOGLE_AUTH || "https://accounts.google.com/o/oauth2/v2/auth");
    for (const [k, v] of Object.entries({ client_id: env.GOOGLE_CLIENT_ID, redirect_uri: back, response_type: "id_token", response_mode: "form_post", scope: "openid profile", prompt: "select_account", hl: lang, nonce, state: id })) to.searchParams.set(k, v);
    return new Response(null, { status: 302, headers: { location: to.href, "cache-control": "no-store", "referrer-policy": "no-referrer" } });
  }
  if (url.pathname === "/signed-in" && request.method === "POST") {
    if (+(request.headers.get("content-length") || 0) > 20_000) return page(lang, "fail", "again", 413);
    const form = await request.formData().catch(() => null), id = String(form?.get("state") || ""), token = form?.get("id_token");
    const flow = HEX64.test(id) ? await people(env).flow(id) : null;
    if (!flow) return page(lang, "fail", "again", 400);
    const who = typeof token === "string" ? await claims(token, env, flow.nonce).catch(() => null) : null;
    if (!who) return page(flow.lang, "fail", "again", 400);
    const ticket = await people(env).arrive(id, await sha256("google:" + who.sub), nameOf(who.name), typeof who.picture === "string" ? who.picture : "");
    if (!ticket) return page(flow.lang, "fail", "again", 400);
    const ends = `ticket=${ticket}&state=${flow.state}`;
    // A phone opens the app only from a press or a page's own request, so this one offers both.
    if (flow.web === APP) return page(flow.lang, "done", "open", 200, `${APP}?${ends}`);
    if (flow.web) return new Response(null, { status: 303, headers: { location: `${flow.web}#${ends}`, "cache-control": "no-store", "referrer-policy": "no-referrer" } });
    return new Response(null, { status: 303, headers: { location: `http://127.0.0.1:${flow.port}/?ticket=${ticket}&state=${flow.state}`, "cache-control": "no-store", "referrer-policy": "no-referrer" } });
  }
  return new Response("not found", { status: 404 });
}

// What Google says about the person, once its signature, its addressee and this very attempt are all confirmed.
async function claims(token, env, nonce) {
  const [head, body, mark, ...rest] = token.split("."); if (!mark || rest.length) return null;
  const bytes = (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0)), read = (s) => JSON.parse(new TextDecoder().decode(bytes(s)));
  const { alg, kid } = read(head); if (alg !== "RS256" || !kid) return null;
  const keys = await (await fetch(env.GOOGLE_CERTS || "https://www.googleapis.com/oauth2/v3/certs", { cf: { cacheTtl: 3600 } })).json();
  const jwk = keys.keys.find((k) => k.kid === kid); if (!jwk) return null;
  const key = await crypto.subtle.importKey("jwk", { kty: jwk.kty, n: jwk.n, e: jwk.e }, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
  if (!(await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, bytes(mark), new TextEncoder().encode(`${head}.${body}`)))) return null;
  const c = read(body), now = Date.now() / 1000;
  const good = ["https://accounts.google.com", "accounts.google.com"].includes(c.iss) && c.aud === env.GOOGLE_CLIENT_ID && c.exp > now - 60 && c.iat < now + 300 && c.nonce === nonce && typeof c.sub === "string" && c.sub;
  return good ? c : null;
}
// Google's picture, small, so that a new person has one from the start.
async function picture(address) {
  try {
    const u = new URL(address); if (u.protocol !== "https:" || !u.hostname.endsWith(".googleusercontent.com")) return "";
    const r = await fetch(u.href.replace(/=s\d+(-c)?$/, "=s192-c"), { signal: AbortSignal.timeout(4000), redirect: "manual" }), kind = (r.headers.get("content-type") || "").split(";")[0];
    if (!r.ok || !["image/jpeg", "image/png", "image/webp"].includes(kind)) return "";
    const b = new Uint8Array(await r.arrayBuffer()); if (b.length > 17_000) return "";
    return `data:${kind};base64,${btoa(b.reduce((s, x) => s + String.fromCharCode(x), ""))}`;
  } catch { return ""; }
}

// ---- Everyone on this server ----
export class People extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
    this.sql = (q, ...v) => ctx.storage.sql.exec(q, ...v).toArray();
    this.sql(`CREATE TABLE IF NOT EXISTS people (uid TEXT PRIMARY KEY, google TEXT UNIQUE NOT NULL, handle TEXT UNIQUE, name TEXT NOT NULL, face TEXT NOT NULL DEFAULT '', vault TEXT NOT NULL DEFAULT '', since INTEGER NOT NULL)`);
    this.sql(`CREATE TABLE IF NOT EXISTS sessions (hash TEXT PRIMARY KEY, uid TEXT NOT NULL, seen INTEGER NOT NULL)`);
    this.sql(`CREATE TABLE IF NOT EXISTS links (a TEXT NOT NULL, b TEXT NOT NULL, state INTEGER NOT NULL, PRIMARY KEY (a, b))`);
    this.sql(`CREATE INDEX IF NOT EXISTS links_b ON links (b)`);
    this.sql(`CREATE TABLE IF NOT EXISTS flows (id TEXT PRIMARY KEY, port INTEGER, challenge TEXT, state TEXT, lang TEXT, nonce TEXT, uid TEXT, face TEXT, until INTEGER NOT NULL, web TEXT NOT NULL DEFAULT '')`);
    if (!this.sql("PRAGMA table_info(flows)").some((c) => c.name === "web")) this.sql("ALTER TABLE flows ADD COLUMN web TEXT NOT NULL DEFAULT ''");
    const has = this.sql("PRAGMA table_info(people)").map((c) => c.name);
    if (!has.includes("pub")) this.sql("ALTER TABLE people ADD COLUMN pub TEXT NOT NULL DEFAULT ''"); // what others need to seal something for this person
    if (!has.includes("quiet")) this.sql("ALTER TABLE people ADD COLUMN quiet INTEGER NOT NULL DEFAULT 0"); // letters only from those one wrote to
    // Letters lie under the pair, the smaller uid first. `wrote`: whom somebody has ever written to; that door stays open.
    this.sql(`CREATE TABLE IF NOT EXISTS letters (a TEXT NOT NULL, b TEXT NOT NULL, n INTEGER NOT NULL, uid TEXT NOT NULL, d TEXT NOT NULL, PRIMARY KEY (a, b, n)) WITHOUT ROWID`);
    this.sql(`CREATE TABLE IF NOT EXISTS wrote (uid TEXT NOT NULL, other TEXT NOT NULL, PRIMARY KEY (uid, other)) WITHOUT ROWID`);
    this.paid = 0; this.heard = [];
  }
  // -- letters and ringing, between friends only --
  async letters(ws, from, m) {
    const { uid } = from, other = String(m.uid), l = HEX32.test(other) && this.link(uid, other), [a, b] = uid < other ? [uid, other] : [other, uid]; if (l?.state !== FRIEND) return { ok: false, why: "friend" };
    if (m.t === "letter-get") {
      const before = Number.isSafeInteger(m.before) ? m.before : Number.MAX_SAFE_INTEGER, list = this.sql("SELECT n, uid, d FROM letters WHERE a = ? AND b = ? AND n < ? ORDER BY n DESC LIMIT ?", a, b, before, LETTER_PAGE + 1);
      return { ok: true, more: list.length > LETTER_PAGE, list: list.slice(0, LETTER_PAGE).reverse() };
    }
    if (m.t === "letter-drop") {
      if (!Number.isSafeInteger(m.at) || !this.sql("DELETE FROM letters WHERE a = ? AND b = ? AND n = ? AND uid = ? RETURNING n", a, b, m.at, uid).length) return { ok: false };
      this.heard = this.heard.filter((h) => h.n !== m.at); this.send(uid, { t: "letter-gone", with: other, at: m.at }); this.send(other, { t: "letter-gone", with: uid, at: m.at }); return { ok: true };
    }
    if (typeof m.d !== "string" || !m.d || m.d.length > (m.t === "ring" ? 2000 : MAX_LETTER)) return { ok: false };
    const now = Date.now(), key = m.t === "ring" ? "rings" : "wrote", span = m.t === "ring" ? 60_000 : 10_000; from[key] = (from[key] || []).filter((t) => t > now - span);
    if (from[key].length >= (m.t === "ring" ? RINGS_PER_MINUTE : 12)) return { ok: false, why: "fast" };
    from[key].push(now); ws.serializeAttachment(from);
    if (m.t === "ring") { if (!this.open(other).length) return { ok: false, why: "away" }; this.send(other, { t: "ring", from: uid, d: m.d }); return { ok: true }; }
    const k = typeof m.k === "string" ? m.k.slice(0, 40) : "", again = k && this.heard.find((h) => h.key === uid + k); if (again) return { ok: true, at: again.n }; // sent twice, because the answer to the first was lost
    if (this.sql("SELECT quiet FROM people WHERE uid = ?", other)[0]?.quiet && !this.sql("SELECT uid FROM wrote WHERE uid = ? AND other = ?", other, uid)[0]) return { ok: false, why: "quiet" };
    if (!this.paid) { if (!(await this.env.BUDGET.get(this.env.BUDGET.idFromName("chat")).spend(LETTER_SHARE, LETTERS_PER_DAY))) return { ok: false, why: "day" }; this.paid += LETTER_SHARE; }
    this.paid--; if (this.link(uid, other)?.state !== FRIEND) return { ok: false, why: "friend" };
    const n = Math.max(now, (this.newest(uid, other) || 0) + 1); this.sql("INSERT INTO letters (a, b, n, uid, d) VALUES (?, ?, ?, ?, ?)", a, b, n, uid, m.d); this.sql("INSERT OR IGNORE INTO wrote (uid, other) VALUES (?, ?)", uid, other);
    if (k) this.heard = [...this.heard.slice(-200), { key: uid + k, n }];
    this.send(uid, { t: "letter", with: other, from: uid, k, at: n, d: m.d }); this.send(other, { t: "letter", with: uid, from: uid, at: n, d: m.d }); return { ok: true, at: n };
  }
  newest(x, y) { const [a, b] = x < y ? [x, y] : [y, x]; return this.sql("SELECT n FROM letters WHERE a = ? AND b = ? ORDER BY n DESC LIMIT 1", a, b)[0]?.n || 0; }
  // -- signing in --
  begin({ port, web, challenge, state, lang }) {
    const id = random(), nonce = random(16), now = Date.now();
    this.sql("DELETE FROM flows WHERE until < ?", now); this.sql("DELETE FROM sessions WHERE seen < ?", now - SESSION);
    this.sql("INSERT INTO flows (id, port, web, challenge, state, lang, nonce, until) VALUES (?, ?, ?, ?, ?, ?, ?, ?)", id, port || 0, web, challenge, state, lang, nonce, now + FLOW);
    return { id, nonce };
  }
  flow(id) { return this.sql("SELECT port, web, state, lang, nonce FROM flows WHERE id = ? AND uid IS NULL AND until > ?", id, Date.now())[0] || null; }
  async arrive(id, google, name, address) {
    const isNew = !this.sql("SELECT uid FROM people WHERE google = ?", google)[0], face = isNew ? await picture(address) : "";
    if (!this.flow(id)) return null; // used meanwhile
    this.sql("INSERT OR IGNORE INTO people (uid, google, name, since) VALUES (?, ?, ?, ?)", random(16), google, name, Date.now());
    const { uid } = this.sql("SELECT uid FROM people WHERE google = ?", google)[0], ticket = random();
    this.sql("UPDATE flows SET id = ?, uid = ?, face = ?, until = ? WHERE id = ?", ticket, uid, face, Date.now() + 60_000, id);
    return ticket;
  }
  // -- connections: with a session, or to turn a ticket into one --
  async fetch(request) {
    const [protocol, token] = (request.headers.get("Sec-WebSocket-Protocol") || "").split(",").map((s) => s.trim());
    if (protocol !== PROTOCOL) return new Response("bad protocol", { status: 400 });
    const [client, server] = Object.values(new WebSocketPair()), answer = new Response(null, { status: 101, webSocket: client, headers: { "Sec-WebSocket-Protocol": PROTOCOL } });
    if (!token) { this.ctx.acceptWebSocket(server, ["guest"]); server.serializeAttachment({ start: Date.now(), count: 0 }); server.send(JSON.stringify({ t: "open", google: !!this.env.GOOGLE_CLIENT_ID, web: isSite(request.headers.get("Origin"), this.env, new URL(request.url).origin) })); return answer; }
    const hash = HEX64.test(token) ? await sha256(token) : "", uid = this.sql("SELECT uid FROM sessions WHERE hash = ?", hash)[0]?.uid;
    if (!uid) { server.accept(); server.close(4003, "unauthorized"); return answer; }
    this.sql("UPDATE sessions SET seen = ? WHERE hash = ? AND seen < ?", Date.now(), hash, Date.now() - 24 * 3600_000);
    const old = this.open(uid); if (old.length >= MAX_SOCKETS) old[0].close(1000, "too many");
    this.ctx.acceptWebSocket(server, [uid]); server.serializeAttachment({ uid, hash, start: Date.now(), count: 0 });
    server.send(JSON.stringify({ t: "hello", you: this.me(uid), friends: this.links(uid).map((l) => ({ ...this.seen(uid, l.other, l), last: l.state === FRIEND ? this.newest(uid, l.other) : 0 })) }));
    if (!old.length) this.tell(uid);
    return answer;
  }
  open(uid, except) { return this.ctx.getWebSockets(uid).filter((ws) => ws.readyState === WebSocket.OPEN && ws !== except); }
  send(uid, m, except) { const text = JSON.stringify(m); for (const ws of this.open(uid, except)) ws.send(text); }
  // -- people as others see them --
  person(uid) { return this.sql("SELECT uid, handle, name, face, vault, pub, quiet FROM people WHERE uid = ?", uid)[0]; }
  me(uid) { const { vault, ...p } = this.person(uid); return { ...p, quiet: !!p.quiet, vault: vault || "" }; }
  links(uid) { return this.sql("SELECT a, b, state FROM links WHERE (a = ?1 AND state != 2) OR (b = ?1 AND state != 2) OR (a = ?1 AND state = 2)", uid).map((l) => ({ ...l, other: l.a === uid ? l.b : l.a })); }
  link(x, y) { return this.sql("SELECT a, b, state FROM links WHERE (a = ?1 AND b = ?2) OR (a = ?2 AND b = ?1)", x, y)[0]; }
  // A refused request looks to its sender as if still unanswered. Only friends see who is online.
  seen(viewer, uid, l, except) {
    const { vault, quiet, ...p } = this.person(uid), state = l.state === FRIEND ? "friend" : l.a === viewer ? "asked" : "asks";
    return { ...p, state, online: state === "friend" && this.open(uid, except).length > 0 };
  }
  tell(uid, except) { for (const l of this.links(uid)) if (l.state === FRIEND || l.a === uid) { if (l.state !== REFUSED) this.send(l.other, { t: "person", person: this.seen(l.other, uid, l, except) }); } }
  both(x, y) {
    const l = this.link(x, y);
    for (const [viewer, other] of [[x, y], [y, x]]) this.send(viewer, l && (l.state !== REFUSED || l.a === viewer) ? { t: "person", person: this.seen(viewer, other, l) } : { t: "gone", uid: other });
  }
  // -- what a person may do --
  async webSocketMessage(ws, raw) {
    const from = ws.deserializeAttachment(), now = Date.now(); if (now - from.start > 60_000) { from.start = now; from.count = 0; }
    from.count++; ws.serializeAttachment(from);
    if (typeof raw !== "string" || raw.length > (from.uid ? 10_000 : 2000) || from.count > (from.uid ? 240 : 10)) return ws.close(4009, "limit");
    let m; try { m = JSON.parse(raw); } catch { return ws.close(4000, "bad message"); }
    if (!from.uid) return m?.t === "ticket" ? this.exchange(ws, m) : ws.close(4000, "bad message");
    const reply = ["letter", "letter-get", "letter-drop", "ring"].includes(m?.t) ? await this.letters(ws, from, m) : this.act(from, ws, m || {});
    if (Number.isInteger(m?.n)) try { ws.send(JSON.stringify({ t: "re", n: m.n, ...reply })); } catch {}
  }
  async exchange(ws, { ticket, verifier }) {
    const challenge = await sha256(String(verifier)), f = this.sql("SELECT uid, face, challenge FROM flows WHERE id = ? AND uid IS NOT NULL AND until > ?", String(ticket), Date.now())[0];
    if (!f || f.challenge !== challenge) return ws.send(JSON.stringify({ t: "no" }));
    this.sql("DELETE FROM flows WHERE id = ?", String(ticket));
    const token = random(); this.sql("INSERT INTO sessions (hash, uid, seen) VALUES (?, ?, ?)", await sha256(token), f.uid, Date.now());
    ws.send(JSON.stringify({ t: "session", token, you: this.me(f.uid), picture: f.face || "" })); ws.close(1000, "done");
  }
  act({ uid, hash }, ws, m) {
    const byHandle = (h) => (isHandle(h) ? this.sql("SELECT uid FROM people WHERE handle = ?", h)[0]?.uid : null);
    if (m.t === "me") {
      const p = this.person(uid), name = m.name === undefined ? p.name : nameOf(m.name), face = m.face === undefined ? p.face : m.face, handle = m.handle === undefined ? p.handle : m.handle, pub = m.pub === undefined ? p.pub : m.pub, quiet = m.quiet === undefined ? p.quiet : +!!m.quiet;
      if (!name || (face !== "" && !HEX32.test(face)) || (pub !== "" && !HEX64.test(pub)) || (m.handle !== undefined && !isHandle(m.handle))) return { ok: false, why: "bad" };
      if (handle !== p.handle && byHandle(handle)) return { ok: false, why: "taken" };
      if (name === p.name && face === p.face && handle === p.handle && pub === p.pub && quiet === p.quiet) return { ok: true };
      this.sql("UPDATE people SET name = ?, face = ?, handle = ?, pub = ?, quiet = ? WHERE uid = ?", name, face, handle, pub, quiet, uid);
      this.send(uid, { t: "me", you: this.me(uid) }); this.tell(uid); return { ok: true };
    }
    // The key to the sealed account is set once; every computer after the first receives it.
    if (m.t === "vault") { if (!/^[0-9A-Z-]{29}$/.test(m.key)) return { ok: false }; this.sql("UPDATE people SET vault = ? WHERE uid = ? AND vault = ''", m.key, uid); return { ok: true, key: this.person(uid).vault }; }
    if (m.t === "kept") { this.send(uid, { t: "kept" }, ws); return { ok: true }; }
    if (m.t === "free") return { ok: isHandle(m.handle) && [undefined, uid].includes(byHandle(m.handle)) };
    if (m.t === "ask") {
      const other = byHandle(m.handle); if (!other) return { ok: false, why: "nobody" }; if (other === uid) return { ok: false, why: "self" };
      if (!this.person(uid).handle) return { ok: false, why: "bad" };
      const l = this.link(uid, other), mine = this.links(uid), name = this.person(other).name;
      if (l?.state === FRIEND) return { ok: false, why: "already", name };
      if (l && l.a === uid) return { ok: true, name }; // asked before: answered or not is not told
      if (mine.filter((x) => x.state === FRIEND).length >= MAX_FRIENDS || mine.filter((x) => x.a === uid && x.state !== FRIEND).length >= MAX_ASKED || this.links(other).length >= MAX_FRIENDS * 2) return { ok: false, why: "many" };
      if (l) this.sql("UPDATE links SET state = 1 WHERE a = ? AND b = ?", l.a, l.b); // both asked, or the one who refused changed their mind
      else this.sql("INSERT INTO links (a, b, state) VALUES (?, ?, 0)", uid, other);
      this.both(uid, other); return { ok: true, name, friends: !!l };
    }
    if (m.t === "accept" || m.t === "drop") {
      const l = this.link(uid, String(m.uid)); if (!l) return { ok: false };
      if (m.t === "accept") { if (l.b !== uid || l.state === FRIEND) return { ok: false }; this.sql("UPDATE links SET state = 1 WHERE a = ? AND b = ?", l.a, l.b); }
      else if (l.state === ASKED && l.b === uid) this.sql("UPDATE links SET state = 2 WHERE a = ? AND b = ?", l.a, l.b); // refused: may not ask again
      else if (l.state === REFUSED && l.a === uid) return { ok: false };
      else this.sql("DELETE FROM links WHERE a = ? AND b = ?", l.a, l.b);
      this.both(uid, l.a === uid ? l.b : l.a); return { ok: true };
    }
    if (m.t === "out") { this.sql("DELETE FROM sessions WHERE hash = ?", hash); return { ok: true }; }
    return { ok: false };
  }
  webSocketClose(ws, code) { try { ws.close(code === 1005 || code === 1006 ? 1000 : code); } catch {} this.gone(ws); }
  webSocketError(ws) { this.gone(ws); }
  gone(ws) { const { uid } = ws.deserializeAttachment(); if (uid && !this.open(uid, ws).length) this.tell(uid, ws); }
}
