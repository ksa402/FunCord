// Who one is: the picture reaches friends inside and outside, can be hidden in a room, and the account opens on another computer. (testing build)
process.env.FLAGS = "--use-fake-device-for-media-stream --use-fake-ui-for-media-stream --mute-audio --autoplay-policy=no-user-gesture-required";
const { launch, wait, end } = require("./apps.cjs"), assert = require("assert");
(async () => {
  const [a, b, c] = await Promise.all(["a", "b", "c"].map((n, i) => launch(n, i)));
  const picture = (sel) => `!!document.querySelector(${JSON.stringify(sel)})?.src.startsWith('data:image/')`;
  await a.hello("سعد"); await b.hello("فهد");
  await a.js(`(async()=>{const k=document.createElement('canvas');k.width=640;k.height=480;const g=k.getContext('2d');g.fillStyle='#c63';g.fillRect(0,0,640,480);g.fillStyle='#fff';g.fillRect(200,120,200,200);const q=await new Promise(r=>k.toBlob(r,'image/png')),d=new DataTransfer();d.items.add(new File([q],'me.png',{type:'image/png'}));const f=document.getElementById('faceFile');f.files=d.files;await f.onchange()})()`);
  await a.until(picture("#meFace img"));
  await a.js("(()=>{document.getElementById('newRoomName').value='الأصحاب';document.getElementById('newRoom').requestSubmit()})()"); await a.until("/^([0-9A-Z]{4}-){3}/.test(document.body.dataset.code||'')");
  const code = await a.js("document.body.dataset.code");
  await b.js(`(()=>{document.getElementById('joinCode').value='${code}';document.getElementById('joinRoom').requestSubmit()})()`);
  await b.until(picture("#people .person:not(:first-child) .av img")); console.log("ok a friend inside sees the picture");
  await b.click("roomLeave"); await b.until("document.body.dataset.view==='home'"); await b.until(picture("#lobbyPeople .av img")); console.log("ok a friend outside sees it too");
  await a.js(`(async()=>{await window.__TAURI__.core.invoke('room_face',{code:'${code}',show:false})})()`); await a.js("(async()=>{const n=document.getElementById('name');await n.onchange()})()"); await b.until("!!document.querySelector('#lobbyPeople .guest')&&!document.querySelector('#lobbyPeople .av img')"); console.log("ok hidden in this room");
  await a.js(`(async()=>{await window.__TAURI__.core.invoke('room_face',{code:'${code}',show:true})})()`);
  // The same person on a second computer
  await a.click("roomLeave"); const key = await a.js("window.__TAURI__.core.invoke('account_key')"); await wait(4000);
  await c.js("(()=>{document.getElementById('keyInput').value='AAAA-BBBB';document.getElementById('keyForm').requestSubmit()})()"); await c.until("document.getElementById('keyNote').textContent.includes('ناقص')");
  await c.js(`(()=>{document.getElementById('keyInput').value=${JSON.stringify(key)};document.getElementById('keyForm').requestSubmit()})()`);
  await c.until("document.body.dataset.view==='home'&&document.getElementById('meName').textContent==='سعد'"); await c.until(picture("#meFace img")); await c.until("document.querySelector('#roomList li b')?.textContent==='الأصحاب'"); console.log("ok the account opens on another computer: name, picture, rooms");
  await a.js("document.getElementById('lobbyJoin').click()"); await a.until("document.body.dataset.view==='room'"); await wait(1500); await c.js("document.getElementById('lobbyJoin').click()"); await c.until("document.body.dataset.view==='room'"); await a.until("document.body.dataset.view==='home'"); await wait(2000); assert.equal(await c.js("document.body.dataset.view"), "room"); console.log("ok in a room from one computer: the newer stays");
  await c.choose("langChoice", "en"); await c.until("document.documentElement.dir==='ltr'&&document.querySelector('#roomLeave').textContent==='Leave'"); console.log("ok English at once");
})().then(() => 0, (e) => { console.error("FAIL", e.message); return 1; }).then(end);
