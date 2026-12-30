// Codes, encryption, the connection to the server, and what is kept there. The same as native/src/{secure,signal,vault}.rs,
// and checked against them by test/web.cjs.
const A = "0123456789ABCDEFGHJKMNPQRSTVWXYZ", enc = new TextEncoder(), dec = new TextDecoder(), S = crypto.subtle;
const hexOf = (b) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
const bytes = (n) => crypto.getRandomValues(new Uint8Array(n)), letters = (b) => [...b].map((x) => A[x & 31]).join("");
const to64 = (b) => { let t = ""; for (let i = 0; i < b.length; i += 8192) t += String.fromCharCode(...b.subarray(i, i + 8192)); return btoa(t); }, from64 = (t) => Uint8Array.from(atob(t), (c) => c.charCodeAt(0));
let usual = "", cameWith = false; const cache = new Map();
const clean = (t) => String(t).split("@")[0].toUpperCase().replace(/O/g, "0").replace(/[IL]/g, "1").replace(/[^0-9A-Z]/g, "");
const hostOf = (t) => {
  t = String(t).trim().toLowerCase().split("://").pop().split(/[/?#]/)[0]; const [name, port = "443", ...more] = t.split(":"), local = name === "127.0.0.1" || name === "localhost";
  return !more.length && name.length <= 100 && (name.includes(".") || local) && !/^\.|\.$/.test(name) && /^[a-z0-9.-]+$/.test(name) && /^\d+$/.test(port) && +port < 65536 ? t : null;
};
const after = (t) => { const i = String(t).indexOf("@"); return i < 0 ? null : String(t).slice(i + 1); };
const valid = (t, n) => (after(t) === null || !!hostOf(after(t))) && clean(t).length === n && [...clean(t)].every((c) => A.includes(c));
// Only a server on this very computer, for tests, is spoken to in the open; and only from a page that is there too.
export const wsOf = (host) => (host ? `${/^(127\.0\.0\.1|localhost)(:|$)/.test(host) && (["127.0.0.1", "localhost"].includes(location.hostname) || window.FUNCORD_TESTING) ? "ws" : "wss"}://${host}` : "");
async function hkdf(secret, salt, info, n = 32) { const k = await S.importKey("raw", enc.encode(secret), "HKDF", false, ["deriveBits"]); return new Uint8Array(await S.deriveBits({ name: "HKDF", hash: "SHA-256", salt: enc.encode(salt), info: enc.encode(info) }, k, n * 8)); }
class Room {
  static make(code, purpose) { const k = purpose + clean(code); if (!cache.has(k)) cache.set(k, (async () => { const r = new Room(); r.id = hexOf(await hkdf(clean(code), purpose, "room")); r.key = await S.importKey("raw", await hkdf(clean(code), purpose, "signal"), "AES-GCM", false, ["encrypt", "decrypt"]); return r; })()); return cache.get(k); }
  async seal(context, value) { const iv = bytes(12), body = new Uint8Array(await S.encrypt({ name: "AES-GCM", iv, additionalData: enc.encode(context) }, this.key, enc.encode(JSON.stringify(value)))), all = new Uint8Array(12 + body.length); all.set(iv); all.set(body, 12); return to64(all); }
  async unseal(context, text) { const b = from64(text); return JSON.parse(dec.decode(await S.decrypt({ name: "AES-GCM", iv: b.subarray(0, 12), additionalData: enc.encode(context) }, this.key, b.subarray(12)))); }
  async proof(secret) { const k = await S.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]); return hexOf(await S.sign("HMAC", k, enc.encode(this.id))); }
}
// X25519 by hand: not every phone's browser has it yet. Used once for a friend and then remembered.
const P = 2n ** 255n - 19n, mod = (x) => ((x % P) + P) % P, power = (b, e) => { let r = 1n; for (b = mod(b); e; e >>= 1n, b = (b * b) % P) if (e & 1n) r = (r * b) % P; return r; };
const number = (b) => b.reduceRight((n, x) => (n << 8n) | BigInt(x), 0n);
export function x25519(secret, point) {
  const k = Uint8Array.from(secret), u = Uint8Array.from(point); k[0] &= 248; k[31] = (k[31] & 127) | 64; u[31] &= 127; const n = number(k), x1 = mod(number(u)); let x2 = 1n, z2 = 0n, x3 = x1, z3 = 1n, swap = 0n;
  for (let t = 254n; t >= 0n; t--) {
    const bit = (n >> t) & 1n; if (swap ^ bit) [x2, x3, z2, z3] = [x3, x2, z3, z2]; swap = bit; const A = x2 + z2, AA = (A * A) % P, B = mod(x2 - z2), BB = (B * B) % P, E = mod(AA - BB), DA = mod((x3 - z3) * A), CB = mod((x3 + z3) * B);
    x3 = mod((DA + CB) ** 2n); z3 = mod(x1 * (DA - CB) ** 2n); x2 = (AA * BB) % P; z2 = mod(E * (AA + 121665n * E));
  }
  if (swap) [x2, z2] = [x3, z3]; let r = (x2 * power(z2, P - 2n)) % P; return Uint8Array.from({ length: 32 }, () => { const b = Number(r & 255n); r >>= 8n; return b; });
}
const pairSecret = (account) => hkdf(clean(account), "shoof-pair-v1", "secret"), pairs = new Map(), BASE = Uint8Array.from({ length: 32 }, (_, i) => (i ? 0 : 9));
export const secure = {
  /// What friends need to seal something for this account, and the seal of the two. See native/src/secure.rs.
  pairPublic: async (account) => { const k = "=" + account; if (!pairs.has(k)) pairs.set(k, hexOf(x25519(await pairSecret(account), BASE))); return pairs.get(k); },
  async pair(account, theirs) { const k = account + theirs; if (!pairs.has(k)) { const s = secure.isHex(theirs, 64) && x25519(await pairSecret(account), Uint8Array.from(theirs.match(/../g), (h) => parseInt(h, 16))); pairs.set(k, s && s.some(Boolean) ? await Room.make(hexOf(s), "shoof-pair-v1") : null); } return pairs.get(k); },
  random: (n) => hexOf(bytes(n)), hash: async (t, n = 16) => hexOf(await S.digest("SHA-256", enc.encode(t))).slice(0, n), isHex: (t, n) => typeof t === "string" && t.length === n && /^[0-9a-f]+$/.test(t),
  newCode: () => secure.format(letters(bytes(16))), newKey: () => secure.format(letters(bytes(24))), isCode: (t) => valid(t, 16), isKey: (t) => valid(t, 24), hostOf,
  usual(host, came) { usual = host; cameWith = came; },
  server: (code) => wsOf(hostOf(after(code) ?? "") || usual),
  on: (code, host) => secure.format(host ? clean(code) + "@" + host : code),
  same: (a, b) => clean(a) === clean(b) && secure.server(a) === secure.server(b), // the same room, however its server is written
  invite: (code) => (code.includes("@") || !usual ? code : code + "@" + usual),
  format(t) { const code = (clean(t).match(/.{1,4}/g) || []).join("-"), host = after(t) === null ? null : hostOf(after(t)); return host && !(cameWith && host === usual) ? code + "@" + host : code; },
  share: (code) => Room.make(code, "shoof-v1"), party: (code) => Room.make(code, "shoof-party-v1"), vault: (secret, what) => Room.make(secret, `shoof-${what}-v1`),
  async shareCode(device, room) { return { code: secure.format(letters(await hkdf(device + room.id, "shoof-share-v1", "code", 16))), token: hexOf(await hkdf(device + room.id, "shoof-share-v1", "token")) }; },
  async passport(device, computer, room) { return ["shoof1", hexOf(await hkdf(device + room.id, "shoof-person-v1", "token")), hexOf(await hkdf(computer + room.id, "shoof-computer-v1", "mark"))]; },
};

/// A connection that comes back by itself. `heard` gets every message in order, and {t:"fatal", code} at a refusal.
export class Signal {
  constructor(url, protocols, heard) { Object.assign(this, { url, protocols, heard, delay: 300, line: Promise.resolve() }); this.go = () => { if (this.pause) { clearTimeout(this.pause); this.open(); } }; addEventListener("online", this.go); this.open(); }
  open() {
    this.pause = 0; const ws = this.ws = new WebSocket(this.url(), this.protocols); let alive = true, beat; const slow = setTimeout(() => ws.close(), 8000); this.waiting ||= [];
    const later = () => { clearInterval(beat); clearTimeout(slow); if (this.ws !== ws || this.over) return; this.ws = null; this.waiting = []; this.pause = setTimeout(() => this.open(), this.delay); this.delay = Math.min(this.delay * 2, 15_000); };
    ws.onopen = () => { clearTimeout(slow); for (const t of this.waiting.splice(0)) ws.send(t); beat = setInterval(() => { if (!alive) { ws.close(); return later(); } alive = false; if (ws.readyState === 1) ws.send("ping"); }, 25_000); };
    ws.onmessage = ({ data }) => { alive = true; this.delay = 300; if (data === "pong") { this.timed?.(); return; } if (this.over) return; let m; try { m = JSON.parse(data); } catch { return; } this.line = this.line.then(() => this.over || this.heard(m)).catch((e) => console.warn("message", e)); };
    ws.onclose = ({ code }) => { if ([4001, 4003, 4008, 4010].includes(code) && !this.over && this.ws === ws) { clearInterval(beat); clearTimeout(slow); const { heard } = this; this.line = this.line.then(() => { if (!this.over) { this.stop(); heard({ t: "fatal", code }); } }); } else later(); };
  }
  /// Milliseconds to the server and back. Asked seldom: it hardly changes, and the server is shared by all.
  async ping() {
    if (this.ws?.readyState !== 1) return null; if (this.at > Date.now() - 15_000) return this.took; const from = performance.now(); this.at = Date.now();
    this.took = await new Promise((ok) => { this.timed = () => ok(Math.round(performance.now() - from)); this.ws.send("ping"); setTimeout(() => ok(null), 2500); }); if (this.took === null) this.at = 0; return this.took;
  }
  send(m) { const t = JSON.stringify(m); if (this.ws?.readyState === 1) this.ws.send(t); else if (this.ws) this.waiting.push(t); }
  stop() { this.over = true; clearTimeout(this.pause); removeEventListener("online", this.go); const ws = this.ws; if (ws) setTimeout(() => ws.close(1000), ws.readyState === 1 ? 0 : 500); }
}

// ---- Small sealed things on the server ----
const FACE = /^data:image\/(webp|jpeg|png);base64,[A-Za-z0-9+/=]+$/;
export const vault = {
  isFace: (t) => typeof t === "string" && t.length <= 24_000 && FACE.test(t),
  /// One question, one answer; null when none came in time.
  once: (url, question, fits = () => true) => new Promise((ok) => {
    if (!/^wss?:/.test(url)) return ok(null); const ws = new WebSocket(url, ["shoof1"]), end = (v) => { clearTimeout(t); ok(v); if (ws.readyState < 2) ws.close(1000); }, t = setTimeout(() => end(null), 10_000);
    ws.onopen = () => question && ws.send(JSON.stringify(question)); ws.onmessage = ({ data }) => { try { const m = JSON.parse(data); if (fits(m)) end(m); } catch {} }; ws.onclose = () => end(null);
  }),
  async putFace(server, key, face) { const r = await secure.vault(key, "face"); return (await vault.once(`${server}/vault/${r.id}`, { t: "put", once: true, d: await r.seal("face", face) }))?.t === "saved"; },
  async getFace(server, key) { const r = await secure.vault(key, "face"), m = await vault.once(`${server}/vault/${r.id}`, { t: "get" }), f = m?.d && (await r.unseal("face", m.d).catch(() => null)); return vault.isFace(f) ? f : null; },
  content: (s) => ({ name: s.name, face: s.face, faceKey: s.faceKey, rooms: s.rooms, hidden: s.hidden, device: s.device, code: s.code, token: s.token, friends: s.friends.slice(0, 60) }),
  /// Every room once. Another device may write its code with the server's name, and this one without.
  tidy(s) {
    for (const k of ["rooms", "friends"]) { const once = []; for (const f of s[k]) { const code = secure.format(f.code); if (!once.some((o) => secure.same(o.code, code))) once.push({ ...f, code }); } s[k] = once; }
    s.hidden = s.hidden.map((h) => s.rooms.find((r) => secure.same(r.code, h))?.code || secure.format(h));
  },
  /// Takes over what another device of the same person kept. `both`: this one had news of its own, so the servers of both stay.
  adopt(s, v, both) {
    if (!secure.isHex(v?.device, 64) || !secure.isHex(v.token, 64) || !secure.isCode(v.code || "")) return false;
    const list = (l) => (Array.isArray(l) ? l.filter((x) => typeof x?.code === "string" && typeof x.name === "string").map(({ code, name }) => ({ code, name })) : []), join = (l, old) => [...l, ...(both ? old : [])];
    s.rooms = join(list(v.rooms), s.rooms); s.friends = join(list(v.friends), s.friends); s.hidden = Array.isArray(v.hidden) ? v.hidden.filter((h) => typeof h === "string") : []; Object.assign(s, { device: v.device, code: v.code, token: v.token }); vault.tidy(s);
    if (!both || !s.name) { s.name = String(v.name || "").slice(0, 32); const f = vault.isFace(v.face) && secure.isHex(v.faceKey, 32); s.face = f ? v.face : ""; s.faceKey = f ? v.faceKey : ""; }
    return true;
  },
  async put(server, s) { const r = await secure.vault(s.account, "account"); return answer(r, await vault.once(`${server}/vault/${r.id}`, { t: "put", seen: s.synced, d: await r.seal("account", vault.content(s)) })); },
  async get(server, key) { const r = await secure.vault(key, "account"); return answer(r, await vault.once(`${server}/vault/${r.id}`, { t: "get" })); },
};
async function answer(room, m) {
  if (m?.t === "saved") return { saved: m.at }; if (m?.t === "value" && !m.d) return { empty: true };
  const v = m?.d && (await room.unseal("account", m.d).catch(() => null)); return v ? { newer: v, at: m.at } : { failed: true };
}
