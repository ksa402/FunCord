// node test/admins.test.cjs ws://127.0.0.1:8799 : who is inside, admins, sending out and banning
const WebSocket = require("../server/node_modules/ws"), crypto = require("crypto"), assert = require("assert");
const base = process.argv[2] || "ws://127.0.0.1:8799", hex = (n) => crypto.randomBytes(n).toString("hex"), room = hex(32);
const person = (d) => ({ token: hex(32), mark: hex(32), d });
function open(kind, p, id = hex(16)) {
  const ws = new WebSocket(`${base}/${kind}/${room}/${id}`, p ? ["shoof1", p.token, p.mark] : ["shoof1"]), seen = []; ws.id = id; ws.seen = seen;
  ws.on("message", (m) => seen.push(JSON.parse(m))); ws.on("error", () => {}); ws.closed = new Promise((r) => ws.on("close", (c) => r(c))); ws.say = (m) => ws.send(JSON.stringify(m));
  ws.last = async (test, ms = 5000) => { for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 15))) { const m = seen.findLast(test); if (m) return m; } throw new Error("nothing matched: " + test + JSON.stringify(seen).slice(-700)); };
  return ws;
}
const names = (l) => l.map((x) => x.d).sort().join();
(async () => {
  const [O, A, B, C] = ["owner", "ali", "badr", "caller"].map(person);
  const w = open("peek", C); await w.last((m) => m.t === "hello"); w.say({ t: "card", d: C.d });
  const inside = (people, online) => w.last((m) => m.t === "inside" && names(m.people) === people && (online === undefined || names(m.online) === online) && m === w.seen.at(-1));
  await inside("", "caller");
  const o = open("party", O), ow = await o.last((m) => m.t === "welcome"); assert.equal(ow.owner, ow.you); o.say({ t: "card", d: O.d }); await inside("owner");
  const a = open("party", A), aw = await a.last((m) => m.t === "welcome"); assert.equal(aw.owner, ow.you); assert.notEqual(aw.you, ow.you); a.say({ t: "card", d: A.d });
  let b = open("party", B); const bw = await b.last((m) => m.t === "welcome"); b.say({ t: "card", d: B.d }); await inside("ali,badr,owner", "caller"); console.log("ok those outside see who is in and who is online");
  assert.ok(!JSON.stringify([...w.seen, ...b.seen]).includes(O.token) && !JSON.stringify([...w.seen, ...b.seen, ...o.seen]).includes(A.mark)); console.log("ok nobody learns another's secret or mark");
  a.say({ t: "kick", id: b.id }); a.say({ t: "admin", id: a.id, on: true }); w.say({ t: "kick", id: b.id, ban: true }); w.say({ to: b.id, d: "x" });
  await new Promise((r) => setTimeout(r, 400)); assert.equal(b.readyState, 1); assert.ok(!b.seen.some((m) => m.t === "sig")); console.log("ok ordinary members and those outside have no say");
  o.say({ t: "kick", id: b.id, ban: false }); assert.equal(await b.closed, 4010); assert.equal(b.seen.at(-1).ban, false); assert.ok(await a.last((m) => m.t === "leave" && m.removed)); await inside("ali,owner");
  b = open("party", B); await b.last((m) => m.t === "welcome"); console.log("ok sent out, and back at once");
  b.say({ t: "mute", id: a.id, on: true }); b.say({ t: "name", d: "x" }); await new Promise((r) => setTimeout(r, 300)); assert.ok(!o.seen.some((m) => m.t === "roles")); o.say({ t: "mute", id: b.id, on: true, d: "badr" }); o.say({ t: "name", d: "sealed name" });
  const told = await b.last((m) => m.t === "roles" && m.name); assert.deepEqual([told.mutes, told.name], [[{ pid: bw.you, d: "badr" }], "sealed name"]); await w.last((m) => m.t === "inside" && m.name === "sealed name"); a.say({ t: "mute", id: o.id, on: true }); b.close(); b = open("party", B); assert.equal((await b.last((m) => m.t === "welcome")).mutes.length, 1); o.say({ t: "mute", pid: bw.you, on: false }); await b.last((m) => m.t === "roles" && !m.mutes.length); console.log("ok only admins mute for everyone and name the room; leaving does not lift it");
  o.say({ t: "admin", id: a.id, on: true, d: "ali" }); await a.last((m) => m.t === "roles" && m.admins[0]?.pid === aw.you);
  a.say({ t: "kick", id: o.id, ban: true }); a.say({ t: "admin", id: b.id, on: true }); await new Promise((r) => setTimeout(r, 300)); assert.equal(o.readyState, 1); assert.equal(o.seen.findLast((m) => m.t === "roles").admins.length, 1); console.log("ok an admin can neither remove the owner nor appoint others");
  a.say({ t: "kick", id: b.id, ban: true, d: "badr" }); assert.equal(await b.closed, 4010); assert.equal(b.seen.at(-1).ban, true);
  assert.deepEqual((await o.last((m) => m.t === "roles" && m.bans.length)).bans, [{ pid: bw.you, d: "badr" }]);
  assert.equal(await open("party", B).closed, 4010); assert.equal(await open("peek", B).closed, 4010); assert.equal(await open("party", { token: hex(32), mark: B.mark }).closed, 4010); assert.equal(await open("party", null).closed, 4010); console.log("ok banned: not in, not even looking, not with a new identity on the same computer, not with an old version");
  const c = open("party", C), cw = await c.last((m) => m.t === "welcome"); assert.equal(cw.bans.length, 0); assert.equal(cw.admins.length, 1); console.log("ok others still enter, and the ban list is for admins only");
  a.say({ t: "unban", pid: bw.you }); await o.last((m) => m.t === "roles" && !m.bans.length && m === o.seen.at(-1)); b = open("party", B); await b.last((m) => m.t === "welcome"); console.log("ok ban lifted");
  o.say({ t: "admin", pid: aw.you, on: false }); await a.last((m) => m.t === "roles" && !m.admins.length); o.close(); const back = open("party", O); assert.equal((await back.last((m) => m.t === "welcome")).owner, ow.you); console.log("ok admin rights withdrawn, the owner stays owner");
  const D = person("dana"), d = open("peek", D); await d.last((m) => m.t === "hello"); d.say({ t: "admin", pid: cw.you, on: true, d: "x" }); back.say({ t: "admin", pid: "0".repeat(32), on: true, d: "nobody" }); back.say({ t: "admin", pid: d.seen.find((m) => m.t === "hello").you, on: true, d: "dana" });
  assert.deepEqual((await back.last((m) => m.t === "roles" && m.admins.length)).admins.map((x) => x.d), ["dana"]); await d.last((m) => m.t === "hello" && m.role === "admin"); console.log("ok one who is only online is made an admin, a stranger to the server is not");
  assert.equal(await open("peek", null).closed, 4003); process.exit(0);
})().catch((e) => { console.error("FAIL", e.message, String(e.stack).split("\n").filter((l) => l.includes(".test.cjs")).join(" ")); process.exit(1); });
