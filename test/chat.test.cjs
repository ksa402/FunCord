// node test/chat.test.cjs ws://127.0.0.1:8799 : text in every room and in chats of their own, kept; and since when a room is in use
const WebSocket = require("../server/node_modules/ws"), crypto = require("crypto"), assert = require("assert");
const base = process.argv[2] || "ws://127.0.0.1:8799", hex = (n) => crypto.randomBytes(n).toString("hex"), server = hex(32), wait = (ms) => new Promise((r) => setTimeout(r, ms));
const person = (d) => ({ token: hex(32), mark: hex(32), d });
async function open(kind, p, at, id = hex(16)) {
  const ws = new WebSocket(`${base}/${kind}/${server}/${id}${at ? "?at=" + at : ""}`, ["shoof1", p.token, p.mark]), seen = []; Object.assign(ws, { id, seen });
  ws.on("message", (m) => seen.push(JSON.parse(m))); ws.on("error", () => {}); ws.closed = new Promise((r) => ws.on("close", (c) => r(c))); ws.say = (m) => ws.send(JSON.stringify(m));
  ws.last = async (test, ms = 5000) => { for (const end = Date.now() + ms; Date.now() < end; await wait(15)) { const m = seen.findLast(test); if (m) return m; } throw new Error("nothing matched: " + test + JSON.stringify(seen).slice(-700)); };
  ws.hello = await Promise.race([ws.last((m) => m.t === (kind === "peek" ? "hello" : "welcome"), 9000), ws.closed]); if (ws.hello === 1006) { await wait(3000); return open(kind, p, at, id); } // one computer opens many here: the server asks it to slow down
  return ws;
}
(async () => {
  const [O, A, B, C] = ["owner", "ali", "badr", "salem"].map(person), o = await open("party", O), [ow, aw, bw] = [await open("peek", O), await open("peek", A), await open("peek", B)], now = (w) => w.seen.findLast((m) => m.t === "inside");
  assert.deepEqual([now(aw).chats, now(aw).last], [[{ id: "chat", d: "" }], { main: 0, chat: 0 }]); assert.ok(Math.abs(now(aw).now - Date.now()) < 60000); console.log("ok every server begins with one chat, empty");
  aw.say({ t: "chat-send", at: "chat", d: "one", k: "k1" }); const one = await bw.last((m) => m.t === "chat"); assert.deepEqual([one.at, one.d, one.k, one.pid], ["chat", "one", "k1", aw.hello.you]); await aw.last((m) => m.t === "chat" && m.k === "k1");
  bw.say({ t: "chat-send", at: "main", d: "in the room", k: "k1" }); await aw.last((m) => m.d === "in the room"); aw.say({ t: "chat-send", at: "chat", d: "one", k: "k1" }); await wait(200); assert.equal(bw.seen.filter((m) => m.t === "chat").length, 2); console.log("ok everyone writes, in chats and in rooms, whether inside or not; the same one is never kept twice");
  for (const bad of [{ at: "nowhere", d: "x" }, { at: "chat", d: "" }, { at: "chat", d: "x".repeat(9001) }, { at: "chat", d: 5 }]) aw.say({ t: "chat-send", ...bad }); o.say({ t: "chat-send", at: "chat", d: "x" }); await wait(200); assert.equal(bw.seen.filter((m) => m.t === "chat").length, 2);
  aw.say({ t: "room-add", chat: true, d: "no" }); ow.say({ t: "room-add", chat: true, d: "films" }); const films = (await bw.last((m) => m.chats?.length === 2)).chats[1]; assert.equal(films.d, "films"); assert.equal(now(bw).rooms.length, 1); assert.ok(!o.seen.some((m) => m.rooms?.length > 1)); console.log("ok only admins make chats, and older versions never see one as a room");
  ow.say({ t: "room-name", at: films.id, d: "movies" }); await bw.last((m) => m.chats?.[1]?.d === "movies"); ow.say({ t: "room-order", ids: [films.id, "chat"] }); await bw.last((m) => m.chats?.[0]?.id === films.id);
  // A long history, a page at a time
  const many = await Promise.all(Array.from({ length: 11 }, (_, i) => open("peek", person("w" + i)))); for (const [i, w] of many.entries()) for (let j = 0; j < 10; j++) w.say({ t: "chat-send", at: films.id, d: `m${i}.${j}`, k: "h" + j });
  await bw.last((m) => bw.seen.filter((x) => x.at === films.id && x.t === "chat").length === 110, 15000); let all = [], before;
  for (let i = 0; i < 3; i++) { bw.seen.length = 0; bw.say({ t: "chat-get", at: films.id, before }); const page = await bw.last((m) => m.t === "chat-log"); assert.deepEqual([page.list.length, page.more], [[50, true], [50, true], [10, false]][i]); all = [...page.list, ...all]; before = page.list[0].n; }
  assert.equal(new Set(all.map((m) => m.n)).size, 110); assert.ok(all.every((m, i) => !i || m.n > all[i - 1].n)); console.log("ok history comes a page at a time, in order, every message once");
  for (let i = 0; i < 14; i++) many[0].say({ t: "chat-send", at: "chat", d: "f" + i, k: "f" + i }); assert.equal((await many[0].last((m) => m.t === "chat-no")).why, "fast"); console.log("ok nobody floods a chat");
  // Taking back
  bw.say({ t: "chat-drop", at: "chat", n: one.n }); await wait(200); assert.ok(!aw.seen.some((m) => m.t === "chat-gone")); aw.say({ t: "chat-drop", at: "chat", n: one.n }); assert.equal((await bw.last((m) => m.t === "chat-gone")).n, one.n); const his = all[5]; ow.say({ t: "chat-drop", at: films.id, n: his.n }); await bw.last((m) => m.n === his.n && m.t === "chat-gone"); console.log("ok one takes back one's own messages, and admins anybody's");
  ow.say({ t: "room-drop", at: films.id }); await bw.last((m) => m.chats?.length === 1); bw.seen.length = 0; bw.say({ t: "chat-get", at: films.id }); bw.say({ t: "chat-get", at: "main" }); assert.deepEqual((await bw.last((m) => m.t === "chat-log")).list.map((m) => m.d), ["in the room"]); ow.say({ t: "room-drop", at: "chat" }); await bw.last((m) => m.chats?.length === 0); console.log("ok chats can be removed, also the last one");
  // Since when a room is in use
  const since = (at = "main") => now(bw).rooms.find((r) => r.id === at).since; ow.say({ t: "room-add", d: "games" }); const games = (await bw.last((m) => m.rooms?.length === 2)).rooms[1].id, began = since(); assert.ok(began > 0 && began <= Date.now()); assert.equal(since(games), 0);
  await wait(300); const a = await open("party", A), at = async (t) => { await wait(250); return t(); }; assert.equal(await at(() => since()), began); o.close(1000); assert.equal(await at(() => since()), began); console.log("ok the time of a room goes on while anybody is in it");
  a.say({ t: "go", at: games }); await wait(250); assert.equal(since(), 0); const went = since(games); assert.ok(went > began); a.terminate(); await wait(400); assert.equal(since(games), 0);
  const back = await open("party", A, games); assert.equal(await at(() => since(games)), went); back.close(1000); await wait(300); const c = await open("party", C, games); assert.ok(await at(() => since(games)) > went); c.close(); console.log("ok an empty room starts anew, but not for one whose connection broke for a moment");
  process.exit(0);
})().catch((e) => { console.error("FAIL", e); process.exit(1); });
