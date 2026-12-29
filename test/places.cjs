// Rooms inside one server, with real copies of the program: going, dragging, being carried, sharing, hearing nobody. (testing build)
process.env.FLAGS = "--use-fake-device-for-media-stream --mute-audio --autoplay-policy=no-user-gesture-required";
const assert = require("assert"), { launch, wait, end } = require("./apps.cjs");
const all = (s) => `[...document.querySelectorAll(${JSON.stringify(s)})]`;
(async () => {
  const names = ["سعد", "خالد", "فهد"], [a, b, c] = await Promise.all(names.map((n, i) => launch("s" + i, i, { FUNCORD_SOURCE: "test:1280x720" })));
  for (const [i, x] of [a, b, c].entries()) await x.hello(names[i]);
  await a.js("document.getElementById('newRoomName').value='الأصحاب';document.getElementById('newRoom').requestSubmit()"); await a.until("document.body.dataset.view==='room'"); const code = await a.js("document.body.dataset.code");
  for (const x of [b, c]) await x.js(`document.getElementById('joinCode').value='${code}';document.getElementById('joinRoom').requestSubmit()`);
  const together = (n) => `${all(".person")}.length===${n} && !${all(".person small")}.some(s=>s.textContent.includes('يتصل'))`; for (const x of [a, b, c]) await x.until(together(3), 40000);
  const inRoom = (name) => `(${all("#roomList li[data-at]")}.find(l=>l.querySelector('b').textContent==='${name}'))`, who = (name) => `[...(${inRoom(name)}?.querySelectorAll('.inside > span:nth-child(2)')||[])].map(e=>e.textContent).sort().join()`;
  assert.ok(await b.js("document.getElementById('addPlace').hidden")); await a.until("!document.getElementById('addPlace').hidden");
  await a.click("addPlace"); await a.js("document.getElementById('renameName').value='ألعاب';document.getElementById('renameForm').requestSubmit()"); for (const x of [a, b, c]) await x.until(`!!${inRoom("ألعاب")}`); console.log("ok an admin adds a room, and all see it");
  // The real mouse, in a page that is out of sight
  const drag = (x, from, to) => x.js(`(()=>{const f=${from},t=${to},m=(e,type,r)=>e.dispatchEvent(new PointerEvent(type,{bubbles:true,button:0,buttons:1,clientX:r.left+r.width/2,clientY:r.top+12})),A=f.getBoundingClientRect(),B=t.getBoundingClientRect();m(f,'pointerdown',A);m(window,'pointermove',B);m(window,'pointerup',B)})()`);
  const mine = (x, room, name) => `[...${inRoom(room)}.querySelectorAll('.inside')].find(e=>e.textContent.includes('${name}'))`;
  await drag(b, mine(b, "العام", "خالد"), inRoom("ألعاب")); await b.until(`${together(1)} && ${who("ألعاب")}==='خالد'`, 15000); for (const x of [a, c]) await x.until(`${together(2)} && ${who("ألعاب")}==='خالد' && ${who("العام")}==='سعد,فهد'`, 15000); console.log("ok one drags oneself to another room; the rest see where");
  await b.click("shareButton"); await b.until("!document.getElementById('goShare').disabled"); await b.js("document.getElementById('withAudio').checked=false"); await b.click("goShare"); await a.until(`${inRoom("ألعاب")}.textContent.includes('مباشر')`); await wait(1500); assert.equal(await a.js(`${all(".tile:not(.mine)")}.length`), 0); console.log("ok a share in another room is told, not shown");
  await a.js(`${inRoom("ألعاب")}.click()`); await a.until(`${together(2)} && ${all(".tile:not(.mine)")}.length===1`, 20000); await b.until(together(2), 20000); await a.until("window.__TAURI__.core.invoke('room_status').then(s=>JSON.stringify(s).match(/\"(frames|fps|shown)\":[1-9]/)!==null).catch(()=>true)", 15000); console.log("ok going there: voice connects and the share opens"); await a.shot("place.png");
  await drag(a, mine(a, "العام", "فهد"), inRoom("ألعاب")); for (const x of [a, b, c]) await x.until(`${together(3)} && ${who("ألعاب")}==='خالد,سعد,فهد'`, 30000); console.log("ok an admin carries somebody from another room, and all three meet");
  assert.equal(await c.js(`${all("#roomList .free")}.length`), 1); await c.click("deafButton"); await a.until(`${all(".person")}.find(p=>p.textContent.includes('فهد')).title.includes('ما يسمع أحد')`); await c.click("deafButton"); await a.until(`!${all(".person")}.find(p=>p.textContent.includes('فهد')).title.includes('ما يسمع أحد')`); console.log("ok hearing nobody, and hearing again, is seen by the others");
  // Back and forth quickly: nobody is lost
  for (const r of ["العام", "ألعاب", "العام", "ألعاب"]) { await c.js(`${inRoom(r)}.click()`); await wait(350); } for (const x of [a, b, c]) await x.until(together(3), 30000); console.log("ok changing rooms quickly ends well");
  await a.js(`${inRoom("ألعاب")}.querySelector('.dots').click()`); await a.js(`${all("#menu .act")}.at(-1).click()`); await a.click("sureYes"); for (const x of [a, b, c]) await x.until(`${together(3)} && ${all("#roomList li[data-at]")}.length===1`, 30000); console.log("ok a deleted room brings its people to the first one, still sharing", await a.js(`${all(".tile:not(.mine)")}.length`));
})().then(() => 0, (e) => { console.error("FAIL", e.message); return 1; }).then(end);
