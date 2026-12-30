// node test/members.test.cjs ws://127.0.0.1:8799 : who belongs to a server, also while away; and one member ringing another
const WebSocket = require("../server/node_modules/ws"), crypto = require("crypto"), assert = require("assert");
const base = process.argv[2] || "ws://127.0.0.1:8799", hex = (n) => crypto.randomBytes(n).toString("hex"), server = hex(32), wait = (ms) => new Promise((r) => setTimeout(r, ms));
const person = () => ({ token: hex(32), mark: hex(32) });
async function open(kind, p, id = hex(16)) {
  const ws = new WebSocket(`${base}/${kind}/${server}/${id}`, ["shoof1", p.token, p.mark]), seen = []; Object.assign(ws, { id, seen });
  ws.on("message", (m) => seen.push(JSON.parse(m))); ws.on("error", () => {}); ws.closed = new Promise((r) => ws.on("close", (c) => r(c))); ws.say = (m) => ws.send(JSON.stringify(m));
  ws.last = async (test, ms = 5000) => { for (const end = Date.now() + ms; Date.now() < end; await wait(15)) { const m = seen.findLast(test); if (m) return m; } throw new Error("nothing matched: " + test + JSON.stringify(seen).slice(-700)); };
  ws.hello = await Promise.race([ws.last((m) => m.t === (kind === "peek" ? "hello" : "welcome"), 9000), ws.closed]); if (ws.hello === 1006) { await wait(3000); return open(kind, p, id); }
  return ws;
}
(async () => {
  const [O, A, B, C] = Array.from({ length: 4 }, person), o = await open("party", O), ow = await open("peek", O), aw = await open("peek", A), [op, ap] = [ow, aw].map((w) => w.hello.you);
  assert.deepEqual((await aw.last((m) => m.t === "members")).list, []); ow.say({ t: "card", d: "owner" }); aw.say({ t: "card", d: "ali" }); assert.equal((await ow.last((m) => m.t === "member" && m.pid === ap)).d, "ali"); await aw.last((m) => m.t === "member" && m.pid === op);
  aw.close(); await aw.closed; const bw = await open("peek", B), bp = bw.hello.you; assert.deepEqual((await bw.last((m) => m.t === "members")).list.map((m) => m.d).sort(), ["ali", "owner"]); console.log("ok whoever saved the server is on its list, also while away");
  bw.say({ t: "card", d: "badr" }); await ow.last((m) => m.pid === bp); ow.seen.length = 0; const b2 = await open("peek", B); b2.say({ t: "card", d: "badr again" }); await wait(200); assert.ok(!ow.seen.some((m) => m.t === "member")); b2.say({ t: "card", d: "new name" }); assert.equal((await ow.last((m) => m.t === "member")).d, "new name"); console.log("ok written down when it changes, not at every connection");
  ow.say({ t: "ring", pid: bp, d: "hello" }); for (const w of [bw, b2]) assert.deepEqual(await w.last((m) => m.t === "ring"), { t: "ring", from: op, d: "hello" }); ow.say({ t: "ring", pid: ap, d: "hello" }); assert.deepEqual(await ow.last((m) => m.t === "ring"), { t: "ring", from: ap, away: true });
  bw.seen.length = b2.seen.length = 0; b2.say({ t: "ring", pid: op, d: "yes" }); await ow.last((m) => m.d === "yes"); await wait(100); assert.ok(!bw.seen.some((m) => m.t === "ring")); for (const bad of [{ pid: "x", d: "a" }, { pid: bp }, { pid: bp, d: "x".repeat(2001) }]) ow.say({ t: "ring", ...bad }); o.say({ t: "ring", pid: bp, d: "from the room" }); await wait(200); assert.ok(!bw.seen.some((m) => m.t === "ring")); console.log("ok one member rings another on every device, and hears when nobody is there");
  for (let i = 0; i < 40; i++) ow.say({ t: "ring", pid: bp, d: "r" + i }); await wait(400); assert.ok(bw.seen.filter((m) => m.t === "ring").length <= 30); console.log("ok nobody rings without end");
  bw.say({ t: "member-drop", pid: ap }); await wait(150); assert.ok(!ow.seen.some((m) => m.t === "member-gone")); bw.say({ t: "member-drop", pid: op }); ow.say({ t: "member-drop", pid: ap }); assert.equal((await bw.last((m) => m.t === "member-gone")).pid, ap);
  b2.say({ t: "member-drop" }); await ow.last((m) => m.t === "member-gone" && m.pid === bp); b2.say({ t: "card", d: "once more" }); await wait(150); const cw = await open("peek", C), cp = cw.hello.you; assert.deepEqual((await cw.last((m) => m.t === "members")).list.map((m) => m.d), ["owner"]); console.log("ok one leaves the list by oneself, or an admin takes one off");
  cw.say({ t: "card", d: "salem" }); await ow.last((m) => m.pid === cp); const c = await open("party", C); o.say({ t: "kick", id: c.id, ban: true, d: "" }); await ow.last((m) => m.t === "member-gone" && m.pid === cp); assert.equal(await cw.closed, 4010); console.log("ok a banned one is off the list");
  process.exit(0);
})().catch((e) => { console.error("FAIL", e); process.exit(1); });
