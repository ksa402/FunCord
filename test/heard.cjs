// What really reaches the speaker, not only the mark of who talks: two accounts, then one account on two devices.
// node test/heard.cjs   env: SITE=address/ (one that is already online)
const joinBy = require("./join.cjs"), assert = require("assert"), { backend, browser, wait, end } = require("./browser.cjs");
const T = "window.__TAURI__.core.invoke", people = (n) => `document.querySelectorAll('.person').length===${n}&&![...document.querySelectorAll('.person small')].some(s=>s.checkVisibility())`;
// Listens in on whatever is connected to the way out.
const TAP = `(()=>{const was=AudioNode.prototype.connect;window.__taps=[];AudioNode.prototype.connect=function(to,...a){if(to instanceof AudioDestinationNode&&to.context instanceof AudioContext){const t=to.context.createAnalyser();t.fftSize=2048;was.call(this,t);__taps.push(t);}return was.call(this,to,...a)};
window.__loud=async(ms=3000)=>{let top=0;const d=new Float32Array(2048);for(const e=performance.now()+ms;performance.now()<e;await new Promise(r=>setTimeout(r,25)))for(const t of __taps){if(t.context.state!=='running')continue;t.getFloatTimeDomainData(d);for(const x of d)top=Math.max(top,Math.abs(x))}return +top.toFixed(4)}})()`;
(async () => {
  const [a, b, c] = await Promise.all([browser("one"), browser("two"), browser("same"), backend()]); for (const x of [a, b, c]) await x.cmd("Page.addScriptToEvaluateOnNewDocument", { source: TAP });
  const marks = (x) => x.js("(async()=>{const s=new Set();for(let i=0;i<30;i++){for(const e of document.querySelectorAll('.talking b'))s.add(e.textContent);await new Promise(r=>setTimeout(r,100))}return [...s].join('+')})()");
  const tell = async (what, all) => { const r = await Promise.all(Object.entries(all).map(async ([n, x]) => { const [loud, who] = await Promise.all([x.js("__loud()"), marks(x)]); return [n, loud, who, await x.js("__taps.map(t=>t.context.state).join()")]; })); console.log(what); for (const [n, loud, who, state] of r) console.log("  ", n.padEnd(8), "at the speaker:", loud, "| marked as talking:", who, "|", state); return Object.fromEntries(r.map((x) => [x[0], x[1]])); };
  await a.open(); await a.hello("سعد"); await a.js("document.getElementById('newRoomName').value='صوت';document.getElementById('newRoom').requestSubmit()"); await a.until("!!document.body.dataset.code"); const code = await a.js("document.body.dataset.code");
  await b.open(); await b.hello("فهد"); await b.js(joinBy(code)); for (const x of [a, b]) await x.until(people(2), 25000); await wait(1500);
  const two = await tell("two accounts", { one: a, two: b });
  // A phone that stopped the sound
  await b.js("Promise.all(__taps.map(t=>t.context.state==='running'&&t.context.suspend())).then(()=>1)"); await b.until("__taps.some(t=>t.context.state==='running')", 5000); const back = await b.js("__loud()"); console.log("after the sound was stopped from outside:", back); assert.ok(back > 0.02);
  await b.js("document.getElementById('roomLeave').click()"); await a.until("document.querySelectorAll('.person').length===1");
  const key = await a.js(`${T}('account_key')`); await wait(500); await c.open(); await c.js(`${T}('account_use',{key:${JSON.stringify(key)}})`); await c.open(); await c.until("document.getElementById('meName').textContent==='سعد'"); await c.js(joinBy(code)); for (const x of [a, c]) await x.until(people(2), 25000); await wait(1500);
  const same = await tell("one account on two devices", { one: a, same: c });
  for (const [n, v] of [...Object.entries(two), ...Object.entries(same)]) assert.ok(v > 0.02, n + " hears nothing: " + v); console.log("ok everybody is heard, also between two devices of one account");
})().then(() => 0, (e) => { console.error("FAIL", e.message); return 1; }).then(end);
