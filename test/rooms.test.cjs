// node test/rooms.test.cjs ws://127.0.0.1:8799 : rooms and the relay of server/
const WebSocket = require("../server/node_modules/ws"), crypto = require("crypto"), assert = require("assert");
const base = process.argv[2], hex = (n) => crypto.randomBytes(n).toString("hex");
function open(path) {
  const ws = new WebSocket(base + path, ["shoof1"]), queue = [], waiters = [];
  ws.on("message", (m, binary) => { const v = binary ? m : m.toString()[0] === "{" ? JSON.parse(m) : String(m); waiters.length ? waiters.shift()(v) : queue.push(v); });
  ws.next = () => Promise.race([queue.length ? Promise.resolve(queue.shift()) : new Promise((r) => waiters.push(r)), new Promise((_, j) => setTimeout(() => j(new Error("timeout")), 10000).unref())]);
  ws.ready = new Promise((r) => ws.on("open", r)); ws.closed = new Promise((r) => ws.on("close", r)); ws.on("error", () => {});
  return ws;
}
const old = ({ t, id, ids }) => (t === "join" ? { t, id } : { t, ids }); // what version 3.0.0 reads
(async () => {
  const room = hex(32), [a, b, c] = [hex(16), hex(16), hex(16)], join = (id) => open(`/party/${room}/${id}`);
  const A = join(a); assert.deepEqual(old(await A.next()), { t: "welcome", ids: [] });
  const B = join(b); assert.deepEqual(old(await B.next()), { t: "welcome", ids: [a] }); assert.deepEqual(old(await A.next()), { t: "join", id: b });
  const C = join(c); assert.deepEqual((await C.next()).ids.sort(), [a, b].sort()); await A.next(); await B.next();
  A.send(JSON.stringify({ to: b, d: "x" })); assert.deepEqual(await B.next(), { t: "sig", from: a, d: "x" }); console.log("ok members meet and talk");
  const A2 = join(a); await A2.next(); assert.equal(await A.closed, 4001); assert.deepEqual(old(await B.next()), { t: "join", id: a });
  C.close(); assert.deepEqual(await B.next(), { t: "leave", id: c }); console.log("ok reconnecting keeps the member, leaving is told");
  const more = Array.from({ length: 23 }, () => join(hex(16)));
  assert.equal(await Promise.race([Promise.any(more.map((m) => m.closed)), new Promise((r) => setTimeout(r, 8000))]), 4008); console.log("ok member cap");
  const id = hex(32), x = open(`/relay/${id}/a`), y = open(`/relay/${id}/b`); await x.ready; await y.ready;
  const data = crypto.randomBytes(70000), t = Date.now(); x.send(data); assert.ok(data.equals(await y.next())); y.send(Buffer.from([1])); assert.equal((await x.next()).length, 1); console.log("ok relay both ways", Date.now() - t, "ms");
  let got = 0, n = 0; y.on("message", (m) => (got += m.length)); const start = Date.now();
  await new Promise((r) => { const i = setInterval(() => { x.send(data); if (++n === 250) { clearInterval(i); r(); } }, 20); });
  while (got < 250 * 70000 && Date.now() - start < 20000) await new Promise((r) => setTimeout(r, 20));
  console.log(`relay carried ${(got * 8 / 1e6 / ((Date.now() - start) / 1000)).toFixed(1)} Mbps, ${(got / 250 / 700).toFixed(0)}% arrived`);
  x.close(); await y.closed; console.log("ok relay ends with either side");
  process.exit(0);
})().catch((e) => { console.error("FAIL", e); process.exit(1); });
