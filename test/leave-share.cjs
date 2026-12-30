// STACKS=file: where every thread was when it hung.
// Watches, leaves, then shares, again and again: leaving once could block every later start. (testing build)
const { launch, wait, end } = require("./apps.cjs");
const T = "window.__TAURI__.core.invoke", timed = (x, js, ms) => Promise.race([x.js(js).then(() => true), wait(ms).then(() => false)]);
(async () => {
  const [a, b] = await Promise.all([launch("a", 0), launch("b", 1)]);
  const code = (x) => x.js(`${T}('state').then(s=>s.code)`), start = `${T}('host_start',{source:'test:1280x720',quality:'1080p60',audio:false,noVoice:false,room:false,second:''})`;
  const ca = await code(a); await a.js(start);
  await b.js(`${T}('view_start',{code:'${ca}',fast:false})`);
  let stuck = 0; const rounds = 12;
  for (let i = 0; i < rounds && !stuck; i++) {
    if (i) await b.js(`${T}('view_start',{code:'${ca}',fast:false})`);
    for (let n = 0; n < 80 && !((await b.js(`${T}('view_status')`))?.frames > 5); n++) await wait(100);
    if (!(await timed(b, `${T}('view_stop')`, 4000))) { stuck++; console.log("round", i + 1, "leaving never finished"); break; }
    if (!(await timed(b, start, 4000))) { stuck++; console.log("round", i + 1, "sharing never started"); break; }
    if (!(await timed(b, `${T}('host_stop')`, 4000))) { stuck++; console.log("round", i + 1, "stopping never finished"); break; }
  }
  if (stuck && process.env.STACKS) require("fs").writeFileSync(process.env.STACKS, require("child_process").execFileSync("python", [require("path").join(__dirname, "stacks.py"), String(b.pid)], { maxBuffer: 1e8 }));
  if (stuck) throw new Error("a share after leaving never starts"); console.log(`ok ${rounds} times: watch, leave, share`);
})().then(() => 0, (e) => { console.error("FAIL", e.message); return 1; }).then(end);
