// Drives two isolated copies of the Rust app through their interface (needs a build with --features testing,tauri/custom-protocol).
// node test/ui.cjs ; env: EXE, SHOTS=dir, SOURCE=test:2560x1440
const { execFileSync } = require("child_process"), path = require("path"), assert = require("assert");
const { launch, wait, end } = require("./apps.cjs");
const LIVE = "document.getElementById('watchStatus').hidden && !document.getElementById('watch').hidden";
const source = process.env.SOURCE || "test:2560x1440";
(async () => {
  const [h, v] = await Promise.all([launch("host", 0), launch("viewer", 1)]);
  for (const [x, n] of [[h, "صاحب الجهاز"], [v, "<b>خالد</b>"]]) {
    await x.until("/^([0-9A-Z]{4}-){3}[0-9A-Z]{4}$/.test(document.getElementById('myCode').textContent)");
    await x.hello(n);
  }
  const code = await h.js("document.getElementById('myCode').textContent"); await h.shot("home.png");
  assert.equal(await h.js("window.__TAURI__.core.invoke('state').then(s=>Object.keys(s).join())"), "audio,code,face,faceKey,friends,handle,hidden,homeless,name,noVoice,quality,rooms,server,signed,usual,version"); console.log("ok page never receives the secret tokens");
  const watch = (c) => v.js(`document.getElementById('watchCode').value=${JSON.stringify(c)};document.getElementById('watchForm').requestSubmit()`);
  await watch("1234"); await v.until("document.getElementById('toast').textContent.includes('ناقص')");
  await watch(await v.js("document.getElementById('myCode').textContent")); await v.until("document.getElementById('toast').textContent.includes('جهازك أنت')"); console.log("ok bad and own codes explained");
  await watch(code.toLowerCase()); await v.until("document.getElementById('statusTitle').textContent.includes('ما بدأ')"); console.log("ok viewer waits for host");
  const share = async (first) => {
    await h.click("startShare"); await h.until("document.querySelectorAll('.source').length>0 && !document.getElementById('goShare').disabled");
    if (first) { await h.shot("picker.png"); console.log("sources:", await h.js("[...document.querySelectorAll('.source')].filter(b=>b.querySelector('small').textContent).map(b=>b.innerText.replace(/\\n/g,' ')).join(' | ')"), "thumbs", await h.js("[...document.querySelectorAll('.source img')].every(i=>i.naturalWidth===400)")); await h.js("document.getElementById('cancelPick').click()"); }
    else await h.js("document.getElementById('cancelPick').click()");
    // The synthetic picture is chosen by calling the same command the button calls.
    await h.js(`window.__TAURI__.core.invoke('host_start',{source:'${source}',quality:'native60',audio:false,noVoice:true,room:false,second:''})`);
  };
  await share(true);
  await v.until(LIVE); console.log("ok live at once, the code is enough"); await wait(6000);
  const st = (x, c) => x.js(`window.__TAURI__.core.invoke('${c}')`);
  const cpu = () => JSON.parse(execFileSync("powershell", ["-NoProfile", "-Command", `ConvertTo-Json @(foreach($r in ${h.pid},${v.pid}){$k=@($r)+@((Get-CimInstance Win32_Process -Filter "ParentProcessId=$r").ProcessId);$k+=@($k|select -Skip 1|%{(Get-CimInstance Win32_Process -Filter "ParentProcessId=$_").ProcessId});$p=Get-Process -Id ($k|?{$_}|select -Unique) -ErrorAction SilentlyContinue;@{cpu=($p|measure CPU -Sum).Sum;ram=($p|measure PrivateMemorySize64 -Sum).Sum/1MB}})`]).toString());
  const c0 = cpu(), a = await st(v, "view_status"), t0 = Date.now(); await wait(8000); const b = await st(v, "view_status"), t1 = Date.now(), c1 = cpu();
  const s = (t1 - t0) / 1000; console.log(`video ${b.width}x${b.height} ${((b.frames - a.frames) / s).toFixed(1)} fps ${(((b.bytes - a.bytes) * 8) / s / 1e6).toFixed(1)} Mbps`, "raw", JSON.stringify(b));
  ["host", "viewer"].forEach((n, i) => console.log(`${n} cpu ${(c1[i].cpu - c0[i].cpu).toFixed(1)}s over ~${((t1 - t0) / 1000).toFixed(0)}+s, ram ${Math.round(c1[i].ram)} MB`));
  if (process.env.SHOTS) { console.log(execFileSync("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", path.join(__dirname, "snap.ps1"), v.pid, process.env.SHOTS.replace(/\//g, "\\")]).toString().trim()); }
  await st(h, "host_stop"); await v.until("document.getElementById('statusTitle').textContent.includes('ما بدأ')"); console.log("ok viewer returns to waiting on stop");
  await share(); await v.until(LIVE); console.log("ok friend reconnects by itself");
  await h.js("(async()=>{const c=window.__TAURI__.core;const s=await c.invoke('host_status');await c.invoke('host_kick',{id:s.viewers[0].id})})()");
  await v.until("!document.getElementById('home').hidden"); assert.equal(await v.js("document.querySelectorAll('#friends li').length"), 1); console.log("ok kick, friend saved");
  await v.js("document.querySelector('#friends button').click()"); await v.until("document.getElementById('toast').textContent.includes('أخرجك')"); await v.until("!document.getElementById('home').hidden"); console.log("ok sent away stays out of this share");
  await st(h, "host_stop"); await share(); await v.js("document.querySelector('#friends button').click()"); await v.until(LIVE); console.log("ok and may watch the next one");
  await v.until("window.__TAURI__.core.invoke('view_status').then(s=>s.fast && s.cushion<=300)"); await v.click("watchMode"); await v.until("window.__TAURI__.core.invoke('view_status').then(s=>!s.fast)"); await v.click("watchMode"); await h.until("window.__TAURI__.core.invoke('host_status').then(s=>s.viewers[0]?.fast)"); console.log("ok less delay chosen by the viewer reaches the sharer"); await v.click("leave");
  await h.js("window.__TAURI__.core.invoke('host_stop')");
  await h.click("serverButton"); await h.js("document.getElementById('serverAddress').value='nothing.invalid';document.getElementById('serverForm').requestSubmit()"); await h.until("document.getElementById('serverNote').textContent.includes('ما رد')"); await h.shot("server.png");
  if (process.env.OWN) {
    await h.js(`document.getElementById('serverAddress').value='${process.env.OWN}';document.getElementById('serverForm').requestSubmit()`); await h.until(`document.getElementById('myCode').textContent.endsWith('@${process.env.OWN}')`);
    const own = await h.js("document.getElementById('myCode').textContent"); await share(); await watch(own); await v.until(LIVE); console.log("ok code with someone's own server: friend sets nothing", own.split("@")[1]); await v.click("leave");
    await v.js(`document.getElementById('watchCode').value='';window.__TAURI__.core.invoke('view_start',{code:'${code}',fast:false})`); await wait(2500); assert.notEqual((await st(v, "view_status"))?.frames > 0, true); await st(v, "view_stop"); console.log("ok and nothing of it on the usual server");
  } else await h.js("document.getElementById('serverBox').close()");
  for (const t of ["black", "light", "dark"]) { await h.choose("themeChoice", t); await h.shot(`home-${t}.png`); } console.log("ok three looks");
  h.ws.close(); v.ws.close();
})().then(() => 0, (e) => { console.error("FAIL", e.message); return 1; }).then(end);
