// The first screen: saved rooms and who is in them; the owner, admins, sending out and banning. (testing build)
// Env: SHOTS=dir, OLD=an older testing build that takes part too, AT=@server for a room elsewhere than the build's own server
process.env.FLAGS = "--use-fake-device-for-media-stream --mute-audio --autoplay-policy=no-user-gesture-required";
const assert = require("assert"), { launch, wait, end } = require("./apps.cjs");
const all = (s) => `[...document.querySelectorAll(${JSON.stringify(s)})]`, card = `document.getElementById('lobby')`;
(async () => {
  const names = ["سعد", "خالد", "فهد"], [a, b, c] = await Promise.all(names.map((n, i) => launch("h" + i, i, { FUNCORD_SOURCE: "test:1280x720" })));
  for (const x of [a, b, c]) await x.until("document.body.dataset.view==='hello'"); await a.shot("hello.png");
  for (const [i, x] of [a, b, c].entries()) await x.hello(names[i]); assert.ok(await a.js("!document.getElementById('noRooms').hidden"));
  const join = (x, code) => x.js(`document.getElementById('joinCode').value='${code}';document.getElementById('joinRoom').requestSubmit()`);
  await a.js("document.querySelector('#noRooms .makeRoom').click()"); assert.ok(await a.js("document.getElementById('makeBox').open"));
  await a.js("document.getElementById('newRoomName').value='سيرفر الأصحاب';document.getElementById('newRoom').requestSubmit()"); await a.until("document.body.dataset.view==='room'");
  const code = await a.js("(document.body.dataset.code||'')");
  for (const x of [b, c]) await join(x, code);
  const together = (n) => `${all(".person")}.length===${n} && !${all(".person small")}.some(s=>s.textContent.includes('يتصل'))`;
  for (const x of [a, b, c]) await x.until(together(3), 40000); console.log("ok three in one room");
  await a.until(`/صاحب السيرفر/.test(document.querySelector('.person').title)`); await b.until(`${all(".person")}.find(p=>p.textContent.includes('سعد')).title.includes('صاحب السيرفر')`); console.log("ok its maker is the owner, and all see that");
  // From outside
  await c.click("roomLeave"); await c.until(`document.body.dataset.view==='home' && /شخصين داخل/.test(${card}?.innerText) && /سعد/.test(${card}.innerText) && /خالد/.test(${card}.innerText)`); console.log("ok first screen shows who is inside without entering");
  await a.until(`/فهد/.test(document.querySelector('#roomList .online')?.innerText)`); console.log("ok inside, others see who is online but not in");
  await a.click("shareButton"); await a.until("!document.getElementById('goShare').disabled"); await a.js("document.getElementById('withAudio').checked=false"); await a.click("goShare");
  await c.until(`/مباشر\\s*سعد/.test(${card}.innerText)`); await c.js("document.getElementById('newRoomName').value='سيرفر الدراسة';document.getElementById('newRoom').requestSubmit()"); await c.until("document.body.dataset.view==='room'");
  await c.until(`${all("#serverList button")}.length===2 && ${all("#serverList button")}.some(l=>l.querySelector('.badge')?.textContent==='2')`); console.log("ok from inside one room the others are visible too"); await c.shot("other-room.png");
  await c.click("roomLeave"); await c.until("document.body.dataset.view==='home'"); await wait(500); await c.shot("rooms.png"); await c.choose("themeChoice", "black"); await c.shot("rooms-black.png"); await c.choose("themeChoice", "light"); await c.shot("rooms-light.png");
  const from = `${all("#serverList button")}.find(l=>l.dataset.code==='${code}')`;
  await c.js(`${from}.click();document.getElementById('lobbyJoin').click()`); await c.until(together(3), 30000); console.log("ok one click joins them");
  // Admins
  const menu = async (x, who) => { await x.js(`${all(".person")}.find(p=>p.querySelector('b').textContent==='${who}').dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,clientX:400,clientY:300}))`); return x.js(`${all("#menu .act")}.map(b=>b.textContent)`); };
  const pick = (x, text) => x.js(`${all("#menu .act")}.find(b=>b.textContent.includes('${text}')).click()`);
  assert.ok(!(await menu(b, "فهد")).some((t) => /أخرجه|احظره|أدمن/.test(t))); console.log("ok ordinary members get no admin options");
  await menu(a, "فهد"); await a.shot("admin-menu.png"); await pick(a, "أخرجه"); await c.until("document.body.dataset.view==='home' && document.getElementById('toast').textContent.includes('أخرجك')"); await a.until(`${all(".person")}.length===2`, 3000);
  await c.js(`${from}.click();document.getElementById('lobbyJoin').click()`); for (const x of [a, b, c]) await x.until(together(3), 30000); console.log("ok sent out, and may return at once");
  await menu(a, "خالد"); await pick(a, "خله أدمن"); await b.until(`/أدمن/.test(document.querySelector('.person').title) && !document.getElementById('manageButton').hidden`);
  assert.ok(!(await menu(b, "سعد")).some((t) => /أخرجه|احظره/.test(t))); console.log("ok second admin appointed; cannot touch the owner");
  await menu(b, "فهد"); await pick(b, "احظره"); assert.ok(await b.js("document.getElementById('sure').open")); await b.shot("sure.png"); await b.click("sureYes");
  await c.until(`document.body.dataset.view==='home' && (${from}.click(),document.getElementById('lobbyJoin').hidden) && /محظور/.test(document.getElementById('roomList').innerText)`); await a.until(`${all(".person")}.length===2`, 3000);
  await c.js("document.getElementById('toast').textContent=''");
  await join(c, code); await c.until("document.body.dataset.view==='home' && document.getElementById('toast').textContent.includes('حظرك')"); console.log("ok banned: out, and the code no longer lets in");
  await a.click("manageButton"); await a.until(`${all("#banList b")}[0]?.textContent==='فهد' && ${all("#adminList b")}[0]?.textContent==='خالد'`); await a.shot("manage.png");
  if (process.env.OLD) { const o = await launch("old", 3, { EXE: process.env.OLD }); await o.js(`document.getElementById('joinCode').value='${code}${process.env.AT || ""}';document.getElementById('joinRoom').requestSubmit()`); await wait(3000); assert.equal(await a.js(`${all(".person")}.length`), 2); console.log("ok an old version cannot be used to get around a ban");
    await a.js(`${all("#banList button")}[0].click()`); await a.until(`!${all("#banList li")}.length`); await o.js(`document.getElementById('joinCode').value='${code}${process.env.AT || ""}';document.getElementById('joinRoom').requestSubmit()`); await a.until(together(3), 30000); console.log("ok 3.0.0 still meets 3.1.0 in a room without bans"); o.js("document.getElementById('roomLeave').click()"); await a.until(`${all(".person")}.length===2`, 15000);
  } else { await a.js(`${all("#banList button")}[0].click()`); await a.until(`!${all("#banList li")}.length`); }
  await join(c, code); await c.until(together(3), 30000); await wait(600); await c.until(`!/محظور/.test(document.querySelector('#roomList').innerText)`); console.log("ok ban lifted");
  await a.js(`${all("#adminList button")}[0].click()`); await b.until("document.getElementById('manageButton').hidden"); console.log("ok admin rights withdrawn");
  // The page's program dies: it starts again, returns to the room, and is not a stranger there.
  await a.js("document.getElementById('manage').close()"); b.ws.send(JSON.stringify({ id: 1e6, method: "Page.crash" })); await wait(7000);
  await b.until(`document.body?.dataset.view==='room' && document.getElementById('toast')?.textContent.includes('تعطلت')`); for (const x of [a, b, c]) await x.until(together(3), 40000); console.log("ok after its page dies it comes back to the room by itself");
  await b.click("roomLeave"); await b.until(`/شخصين داخل/.test(${card}.innerText)`); await a.click("roomLeave"); await b.until(`/شخص واحد داخل/.test(${card}.innerText)`); await c.click("roomLeave"); await b.until(`/ما فيه أحد داخل/.test(${card}.innerText) && /متصلين الآن:/.test(${card}.innerText)`); console.log("ok coming and going is seen from outside");
})().then(() => 0, (e) => { console.error("FAIL", e.message); return 1; }).then(end);
