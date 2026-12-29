// node test/places.test.cjs ws://127.0.0.1:8799 : several rooms in one server, going and being carried between them
const WebSocket = require("../server/node_modules/ws"), crypto = require("crypto"), assert = require("assert");
const base = process.argv[2] || "ws://127.0.0.1:8799", hex = (n) => crypto.randomBytes(n).toString("hex"), server = hex(32), wait = (ms) => new Promise((r) => setTimeout(r, ms));
const person = (d) => ({ token: hex(32), mark: hex(32), d });
async function open(kind, p, at, id = hex(16)) {
  const ws = new WebSocket(`${base}/${kind}/${server}/${id}${at ? "?at=" + at : ""}`, ["shoof1", p.token, p.mark]), seen = []; Object.assign(ws, { id, seen });
  ws.on("message", (m) => seen.push(JSON.parse(m))); ws.on("error", () => {}); ws.closed = new Promise((r) => ws.on("close", (c) => r(c))); ws.say = (m) => ws.send(JSON.stringify(m));
  ws.last = async (test, ms = 5000) => { for (const end = Date.now() + ms; Date.now() < end; await wait(15)) { const m = seen.findLast(test); if (m) return m; } throw new Error("nothing matched: " + test + JSON.stringify(seen).slice(-700)); };
  ws.hello = await Promise.race([ws.last((m) => m.t === (kind === "peek" ? "hello" : "welcome"), 9000), ws.closed]); if (ws.hello === 1006) { await wait(3000); return open(kind, p, at, id); } // one computer opens many here: the server asks it to slow down
  if (ws.hello.t) ws.say({ t: "card", d: p.d }); return ws;
}
(async () => {
  const [O, A, B, W] = ["owner", "ali", "badr", "outside"].map(person);
  const w = await open("peek", W), o = await open("party", O), a = await open("party", A), b = await open("party", B), where = (text) => w.last((m) => m.t === "inside" && m.people.map((p) => p.d + "@" + (m.rooms.findIndex((r) => r.id === p.at) + 1)).sort().join() === text && m === w.seen.findLast((x) => x.t === "inside"));
  assert.deepEqual([o.hello.at, o.hello.rooms], ["main", [{ id: "main", d: "" }]]); await where("ali@1,badr@1,owner@1"); console.log("ok a server begins with one room, where everyone comes in");
  for (const x of [a, w]) x.say({ t: "room-add", d: "no" }); await wait(300); assert.ok(!o.seen.some((m) => m.rooms?.length > 1)); o.say({ t: "room-add", d: "games" });
  const second = (await w.last((m) => m.rooms?.length === 2)).rooms[1]; assert.equal(second.d, "games"); await a.last((m) => m.t === "roles" && m.rooms.length === 2); console.log("ok only admins make rooms, and all hear of them");
  a.say({ t: "go", at: second.id }); const came = await a.last((m) => m.t === "welcome" && m.moved); assert.deepEqual([came.at, came.ids], [second.id, []]); assert.deepEqual(await o.last((m) => m.t === "leave"), { t: "leave", id: a.id, removed: true }); await where("ali@2,badr@1,owner@1");
  a.say({ to: b.id, d: "x" }); o.say({ to: b.id, d: "y" }); await b.last((m) => m.t === "sig"); await wait(200); assert.deepEqual(b.seen.filter((m) => m.t === "sig").map((m) => m.d), ["y"]); console.log("ok anyone goes to any room; people in different rooms cannot reach each other");
  b.say({ t: "move", id: a.id, at: "main" }); w.say({ t: "move", pid: a.hello.you, at: "main" }); a.say({ t: "go", at: "nowhere" }); await wait(300); await where("ali@2,badr@1,owner@1");
  o.say({ t: "move", pid: b.hello.you, at: second.id }); assert.deepEqual((await b.last((m) => m.t === "welcome" && m.moved)).ids, [a.id]); assert.equal((await a.last((m) => m.t === "join")).id, b.id); await where("ali@2,badr@2,owner@1"); console.log("ok only admins carry others, also those in another room");
  o.say({ t: "admin", id: a.id, on: true, d: "ali" }); await a.last((m) => m.t === "roles" && m.admins.length); a.say({ t: "move", id: o.id, at: second.id }); await wait(300); await where("ali@2,badr@2,owner@1");
  const aw = await open("peek", A); assert.equal(aw.hello.role, "admin"); assert.equal(w.hello.role, ""); aw.say({ t: "move", id: b.id, at: "main" }); aw.say({ t: "room-name", at: second.id, d: "study" }); await where("ali@2,badr@1,owner@1"); await w.last((m) => m.rooms?.[1]?.d === "study"); console.log("ok admins arrange rooms from outside too, but never carry the owner");
  const again = await open("party", A, second.id, a.id); assert.equal(await a.closed, 4001); assert.equal(again.hello.at, second.id); await where("ali@2,badr@1,owner@1"); console.log("ok a broken connection returns to the same room");
  const crowd = await Promise.all(Array.from({ length: 24 }, (_, i) => open("party", person("x" + i), second.id))); assert.deepEqual(crowd.map((c) => c.hello.at || c.hello).filter((x) => x !== second.id), []); assert.equal((await open("party", person("late"), second.id)).hello, 4008); b.say({ t: "go", at: second.id }); await b.last((m) => m.t === "full"); assert.equal((await open("party", person("early"))).hello.at, "main"); console.log("ok a full room is full, and the server still has place");
  o.say({ t: "room-drop", at: second.id }); assert.equal((await again.last((m) => m.t === "welcome" && m.moved)).at, "main"); await o.last((m) => m.t === "roles" && m.rooms.length === 1); o.say({ t: "room-drop", at: "main" }); await wait(300); assert.equal(w.seen.at(-1).rooms.length, 1); console.log("ok removing a room brings its people to the first one, and the last one stays");
  process.exit(0);
})().catch((e) => { console.error("FAIL", e.message); process.exit(1); });
