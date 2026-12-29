// node test/server.test.cjs ws://127.0.0.1:8799
const WebSocket = require("../server/node_modules/ws");
const crypto = require("crypto"), assert = require("assert");
const base = process.argv[2];
const hex = () => crypto.randomBytes(32).toString("hex");
function open(room, role, token) {
  const ws = new WebSocket(`${base}/room/${room}/${role}`, token ? ["shoof1", token] : ["shoof1"]);
  const queue = [], waiters = [];
  ws.on("message", (m) => { const s = String(m); const v = s[0] === "{" ? JSON.parse(s) : s; waiters.length ? waiters.shift()(v) : queue.push(v); });
  ws.next = () => Promise.race([queue.length ? Promise.resolve(queue.shift()) : new Promise((r) => waiters.push(r)),
    new Promise((_, j) => setTimeout(() => j(new Error("timeout waiting message")), 10000).unref())]);
  ws.closed = new Promise((r) => ws.on("close", (c) => r(c)));
  ws.failed = new Promise((r) => ws.on("error", (e) => r(e.message)));
  return ws;
}
(async () => {
  const room = hex(), token = hex();
  const v1 = open(room, "viewer");
  const w = await v1.next(); assert.equal(w.t, "welcome"); assert.equal(w.online, false);
  const h = open(room, "host", token);
  assert.deepEqual(await h.next(), { t: "viewers", ids: [w.id] });
  assert.deepEqual(await v1.next(), { t: "host", online: true });
  v1.send(JSON.stringify({ t: "sig", d: "abc" }));
  assert.deepEqual(await h.next(), { t: "sig", from: w.id, d: "abc" });
  h.send(JSON.stringify({ t: "sig", to: w.id, d: "xyz" }));
  assert.deepEqual(await v1.next(), { t: "sig", d: "xyz" });
  h.send("ping"); assert.equal(await h.next(), "pong");
  console.log("ok relay, presence, ping");
  assert.equal(await open(room, "host", hex()).closed, 4003); console.log("ok impostor host rejected");
  assert.equal(await open(room, "host").closed, 4003); console.log("ok tokenless host rejected");
  const h2 = open(room, "host", token); await h2.next();
  assert.equal(await h.closed, 4001);
  assert.deepEqual(await v1.next(), { t: "host", online: true });
  h2.send(JSON.stringify({ t: "kick", to: w.id }));
  assert.equal(await v1.closed, 4010);
  assert.deepEqual(await h2.next(), { t: "leave", id: w.id }); console.log("ok reconnect without false offline, kick, leave");
  const v2 = open(room, "viewer"); assert.equal((await v2.next()).online, true); await h2.next();
  h2.close(); assert.deepEqual(await v2.next(), { t: "host", online: false }); console.log("ok host offline");
  v2.send("x".repeat(70000)); assert.equal(await v2.closed, 4009); console.log("ok oversize closed");
  const many = Array.from({ length: 25 }, () => open(room, "viewer"));
  const codes = await Promise.race([Promise.any(many.map((m) => m.closed)), new Promise((r) => setTimeout(r, 8000))]);
  assert.equal(codes, 4008); console.log("ok viewer cap"); 
  assert.match(await open("abc", "viewer").failed, /404/); console.log("ok bad path");
  process.exit(0);
})().catch((e) => { console.error("FAIL", e); process.exit(1); });
