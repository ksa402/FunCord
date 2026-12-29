// The server's keeping of pictures and accounts. node test/vault.test.cjs wss://server
const WebSocket = require("../server/node_modules/ws"), assert = require("assert"), { randomBytes } = require("crypto");
const base = process.argv[2] || "ws://127.0.0.1:8799", id = () => randomBytes(32).toString("hex");
const ask = (place, m) => new Promise((ok, no) => { const w = new WebSocket(`${base}/vault/${place}`, ["shoof1"]); w.on("open", () => w.send(typeof m === "string" ? m : JSON.stringify(m))); w.on("message", (d) => { ok(JSON.parse(d)); w.close(); }); w.on("close", (c) => ok({ closed: c })); w.on("error", no); });
(async () => {
  const a = id(), f = id();
  assert.deepEqual(await ask(a, { t: "get" }), { t: "value", d: null, at: 0 });
  const one = await ask(a, { t: "put", d: "one", seen: 0 }); assert.equal(one.t, "saved");
  assert.deepEqual(await ask(a, { t: "put", d: "two", seen: 0 }), { t: "newer", d: "one", at: one.at });
  const two = await ask(a, { t: "put", d: "two", seen: one.at }); assert.ok(two.t === "saved" && two.at > one.at); assert.equal((await ask(a, { t: "get" })).d, "two"); console.log("ok an account is never overwritten unseen");
  await ask(f, { t: "put", d: "face", once: true }); assert.equal((await ask(f, { t: "put", d: "other", once: true })).t, "saved"); assert.equal((await ask(f, { t: "get" })).d, "face"); console.log("ok a picture never changes under its key");
  assert.equal((await ask(id(), { t: "put", d: "x".repeat(60001) })).closed, 4000); assert.equal((await ask(id(), "no")).closed, 4000); assert.equal((await ask(id(), "x".repeat(70000))).closed, 4009); console.log("ok too large or broken is refused");
})().then(() => process.exit(0), (e) => { console.error("FAIL", e.message); process.exit(1); });
