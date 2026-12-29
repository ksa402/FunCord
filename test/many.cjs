// Several people in one room, all sharing and all watching each other. (testing build) Env: N=6, SIZE=1280x720, SHOTS=dir, ONE=1 (only the first one watches: what a single computer has to do)
process.env.FLAGS = "--use-fake-device-for-media-stream --mute-audio --autoplay-policy=no-user-gesture-required";
const { launch, wait, end } = require("./apps.cjs"), N = +(process.env.N || 6), SIZE = process.env.SIZE || "1280x720";
(async () => {
  const xs = await Promise.all(Array.from({ length: N }, (_, i) => launch("m" + i, i, { FUNCORD_SOURCE: "test:" + SIZE })));
  for (const [i, x] of xs.entries()) { await x.until("/^([0-9A-Z]{4}-){3}/.test(document.getElementById('myCode').textContent)"); await x.hello(`شخص ${i + 1}`); }
  await xs[0].js("document.getElementById('newRoom').requestSubmit()"); await xs[0].until("/^([0-9A-Z]{4}-){3}/.test((document.body.dataset.code||''))");
  const code = await xs[0].js("(document.body.dataset.code||'')"), t = Date.now();
  await Promise.all(xs.slice(1).map((x) => x.js(`document.getElementById('joinCode').value='${code}';document.getElementById('joinRoom').requestSubmit()`)));
  await Promise.all(xs.map((x) => x.until(`document.querySelectorAll('.person').length===${N} && ![...document.querySelectorAll('.person small')].some(s=>s.textContent.includes('يتصل'))`, 40000))); console.log(`ok ${N} members connected in ${((Date.now() - t) / 1000).toFixed(1)} s`);
  await Promise.all(xs.map(async (x) => { await x.click("shareButton"); await x.until("!document.getElementById('goShare').disabled"); await x.js("document.getElementById('withAudio').checked=false"); await x.click("goShare"); }));
  if (process.env.ONE) await Promise.all(xs.slice(1).map(async (x) => { for (let i = 0; i < 60; i++) { await x.js("(async()=>{for(const p of document.querySelectorAll('.person')){p.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true}));[...document.querySelectorAll('#menu .act')].find(b=>b.textContent.includes('أغلق شيره'))?.click()}document.body.dispatchEvent(new MouseEvent('mousedown',{bubbles:true}))})()"); if (await x.js(`document.querySelectorAll('.person .primary:not([hidden])').length`) === N - 1) break; await wait(150); } }));
  const who = process.env.ONE ? xs.slice(0, 1) : xs;
  await Promise.all(who.map((x) => x.until(`[...document.querySelectorAll('.tile')].filter(t=>/fps/.test(t.textContent)).length===${N - 1}`, 40000))); console.log(`ok everyone sees ${N - 1} screens`);
  await wait(2000); const st = () => Promise.all(who.map((x) => x.js("window.__TAURI__.core.invoke('tile_status')"))), a = await st(), t0 = Date.now(); const gpu = require('child_process').spawn('nvidia-smi', ['--query-gpu=utilization.gpu,utilization.encoder,utilization.decoder,memory.used', '--format=csv,noheader']); gpu.stdout.on('data', (d) => console.log('gpu, encoder, decoder, memory:', String(d).trim())); gpu.on('error', () => {}); await wait(7000); const b = await st(), sec = (Date.now() - t0) / 1000;
  const fps = b.flatMap((s, i) => Object.keys(s).map((k) => (s[k].frames - a[i][k].frames) / sec)), breaks = b.flatMap((s) => Object.values(s).map((v) => v.breaks));
  console.log(`${fps.length} pictures of ${SIZE}: slowest ${Math.min(...fps).toFixed(1)} fps, average ${(fps.reduce((p, c) => p + c, 0) / fps.length).toFixed(1)}, breaks ${breaks.reduce((p, c) => p + c, 0)}`);
  if (process.env.SHOTS) require("child_process").execFileSync("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", require("path").join(__dirname, "snap.ps1"), xs[0].pid, process.env.SHOTS.replace(/\//g, "\\")], { env: { ...process.env, RIGHT: "1" } });
})().then(() => 0, (e) => { console.error("FAIL", e.message); return 1; }).then(end);
