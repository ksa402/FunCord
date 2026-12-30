// One account in one room from several devices at once, while others share: every device sees every screen and keeps it.
// node test/devices.cjs   env: SHOTS=dir, NO_APP=1 (browsers only), SITE=address
const assert = require("assert"), { backend, browser, wait, end, PORT } = require("./browser.cjs");
let app; const status = (x) => x.js("window.__TAURI__.core.invoke('tile_status')"), live = (n) => `[...document.querySelectorAll('.tile:not(.mine)')].filter(t=>/fps/.test(t.textContent)).length===${n}`;
const share = async (x) => { await x.js("document.getElementById('shareButton').click()"); await x.until("!document.getElementById('goShare').disabled"); await x.js("document.getElementById('withAudio').checked=false;document.getElementById('goShare').click()"); await x.until("document.getElementById('shareButton').classList.contains('on')"); };
const join = async (x, code) => { await x.js(`document.getElementById('joinCode').value='${code}';document.getElementById('joinRoom').requestSubmit()`); await x.until("document.body.dataset.view==='room'"); };
/// Pictures keep arriving on every one of them, for as long as it takes a wrong reconnection to show.
async function keeps(what, list, screens) {
  for (const x of list) await x.until(live(screens), 25000); const before = await Promise.all(list.map(status)); await wait(12000); const after = await Promise.all(list.map(status));
  list.forEach((x, i) => { const ids = Object.keys(after[i]).filter((id) => after[i][id]); assert.equal(ids.length, screens, x.name); for (const id of ids) { const n = after[i][id].frames - (before[i][id]?.frames ?? 0); assert.ok(before[i][id] && n > 60, `${x.name}: only ${n} pictures in 12 s`); } }); for (const x of list) assert.ok(await x.js(live(screens)), x.name);
  console.log("ok", what);
}
(async () => {
  await backend(); const [a, b, c] = await Promise.all([browser("one"), browser("friend"), browser("two", { width: 820, height: 1100 })]);
  for (const [x, n] of [[a, "سعد"], [b, "فهد"]]) { await x.open(); await x.hello(n); }
  await a.js("document.getElementById('newRoomName').value='أجهزة';document.getElementById('newRoom').requestSubmit()"); await a.until("document.body.dataset.view==='room'&&!!document.body.dataset.code"); const code = await a.js("document.body.dataset.code"); await join(b, code);
  await b.moving(); await share(b); await a.until(live(1), 25000); await wait(3500);
  const key = await a.js("window.__TAURI__.core.invoke('account_key')"); await c.open(); await c.js(`window.__TAURI__.core.invoke('account_use',{key:${JSON.stringify(key)}})`); await c.open(); await c.until("document.getElementById('meName').textContent==='سعد'"); await join(c, code);
  await keeps("a browser's screen on two devices of one account", [a, c], 1); await a.shot("d1"); await c.shot("d2");
  if (!process.env.NO_APP) {
    process.env.FUNCORD_USUAL = process.env.SITE ? new URL(process.env.SITE).host : "127.0.0.1:" + PORT; process.env.FLAGS = "--use-fake-device-for-media-stream --mute-audio --autoplay-policy=no-user-gesture-required"; app = require("./apps.cjs");
    const [p, q] = await Promise.all([app.launch("mine", 0, { FUNCORD_SOURCE: "test:1280x720" }), app.launch("other", 1, { FUNCORD_SOURCE: "test:1280x720" })]); p.name = "the program"; q.name = "a friend's program"; await Promise.all([p.hello("x"), q.hello("خالد")]);
    await p.js(`window.__TAURI__.core.invoke('account_use',{key:${JSON.stringify(key)}})`); await p.js("location.reload()"); await wait(1500); await p.until("document.getElementById('meName')?.textContent==='سعد'"); await join(p, code);
    await keeps("the same with the program as a third", [a, c, p], 1);
    await join(q, code); await share(q); await keeps("the program's screen and a browser's, on all three", [a, c, p], 2); await p.shot("d3.png");
    // Coming in and out must not disturb the others
    await c.js("document.getElementById('roomLeave').click()"); await c.until("document.body.dataset.view==='home'"); await join(c, code); await keeps("one leaves and comes back; the others go on", [a, p, c], 2);
    await share(p); await Promise.all([keeps("one of them shares too: its own other devices see it", [a, c], 3), keeps("and so do the friends", [b, q], 2)]);
  }
})().then(() => 0, (e) => { console.error("FAIL", e.message); return 1; }).then(async (c) => { if (app) { const real = process.exit; process.exit = () => {}; await app.end(c); process.exit = real; } end(c); });
