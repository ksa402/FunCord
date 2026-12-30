// Choosing what to share, with real mouse input: how long the list takes, and whether each click lands and is seen. (testing build)
process.env.FLAGS = "--use-fake-device-for-media-stream --mute-audio --autoplay-policy=no-user-gesture-required";
const { launch, wait, end } = require("./apps.cjs"), assert = require("assert");
(async () => {
  const a = await launch("p", 0); let id = 7e6;
  const mouse = (type, x, y) => a.ws.send(JSON.stringify({ id: ++id, method: "Input.dispatchMouseEvent", params: { type, x, y, button: type === "mouseMoved" ? "none" : "left", clickCount: 1 } }));
  const click = async (x, y) => { mouse("mouseMoved", x, y); mouse("mousePressed", x, y); await wait(60); mouse("mouseReleased", x, y); await wait(250); };
  const at = (sel, i = 0) => a.js(`(()=>{const e=document.querySelectorAll(${JSON.stringify(sel)})[${i}];if(!e)return null;const r=e.getBoundingClientRect(),x=r.left+r.width/2,y=r.top+r.height/2,h=document.elementFromPoint(x,y);return {x,y,hit:!!h&&(e===h||e.contains(h)),over:h&&(h.id||h.className||h.tagName),inside:y<innerHeight&&y>0}})()`);
  await a.hello("سعد"); await a.js("document.getElementById('newRoom').requestSubmit()"); await a.until("/^([0-9A-Z]{4}-){3}/.test((document.body.dataset.code||''))"); await wait(800);
  let p = await at("#shareButton"), t = Date.now(); await click(p.x, p.y); await a.until("document.getElementById('picker').open", 3000);
  await a.until("document.querySelectorAll('.source').length>0", 60000); const n = await a.js("document.querySelectorAll('.source').length");
  console.log(`list of ${n} after ${Date.now() - t} ms; window`, await a.js("[innerWidth,innerHeight,devicePixelRatio].join()"), "start button", JSON.stringify(await at("#goShare"))); await a.shot("pick.png");
  await a.until("[...document.querySelectorAll('.source')].every(e=>e.classList.contains('seen'))", 20000); console.log(`pictures of the screens after ${Date.now() - t} ms`);
  p = await at("#kindApp"); t = Date.now(); await click(p.x, p.y); await a.until("document.getElementById('kindApp').getAttribute('aria-pressed')==='true'&&document.getElementById('sources').children.length>0"); console.log(`programs after ${Date.now() - t} ms:`, await a.js("document.querySelectorAll('.source').length")); await wait(3000); console.log("with pictures:", await a.js("document.querySelectorAll('.source.seen').length")); p = await at("#kindScreen"); await click(p.x, p.y);
  for (let i = 0; i < Math.min(n, 6); i++) { await a.js(`document.querySelectorAll('.source')[${i}].scrollIntoView({block:'nearest'})`); p = await at(".source", i); await click(p.x, p.y); console.log(i, JSON.stringify(p), "chosen", await a.js(`document.querySelectorAll('.source')[${i}]?.getAttribute('aria-pressed')`)); }
  p = await at("#goShare"); await click(p.x, p.y); await wait(2500); console.log("dialog open:", await a.js("document.getElementById('picker').open"), "| toast:", await a.js("document.getElementById('toast').textContent"));
})().then(() => 0, (e) => { console.error("FAIL", e.message); return 1; }).then(end);
