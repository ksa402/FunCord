// Starts isolated copies of the app and drives their pages.
const { spawn, execFileSync } = require("child_process"), fs = require("fs"), path = require("path"), assert = require("assert");
const exe = process.env.EXE || path.join(__dirname, "../native/target/fast/funcord.exe");
const tmp = require("os").tmpdir().replaceAll("\\", "/") + "/funcord-ui-" + process.pid, port0 = 9400 + (process.pid % 400), procs = [];
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
// A command that never answers means the app is stuck: say where, and what each process is doing.
async function limit(what, promise) {
  const r = await Promise.race([promise, wait(12000).then(() => "stuck")]);
  if (r !== "stuck") return r;
  console.log("STUCK", what.slice(0, 160));
  for (const p of procs) console.log(execFileSync("powershell", ["-NoProfile", "-Command", `$p=Get-Process -Id ${p.pid}; "$($p.Id) responding=$($p.Responding) cpu=$($p.CPU)"; $p.Threads | group {"$($_.ThreadState)/$($_.WaitReason)"} | %{"  $($_.Count) $($_.Name)"}; Get-CimInstance Win32_Process -Filter "ParentProcessId=${p.pid}" | %{ $q=$_; Get-CimInstance Win32_Process | ?{$_.ProcessId -eq $q.ProcessId -or $_.ParentProcessId -eq $q.ProcessId} | %{ $t=if($_.CommandLine -match '--type=(\\S+)'){$matches[1]}else{'browser'}; $c=(Get-Process -Id $_.ProcessId).CPU; "  $t cpu=$c" } }`]).toString());
  throw new Error("stuck");
}
async function launch(name, i, extra = {}) {
  fs.mkdirSync(`${tmp}/${name}`, { recursive: true });
  const p = spawn(extra.EXE || exe, [], { stdio: "inherit", env: { ...process.env, FUNCORD_DATA: `${tmp}/${name}`, FUNCORD_LANG: "ar", ...extra, FUNCORD_BROWSER_ARGS: `${process.env.FLAGS || ""} --disable-features=CalculateNativeWinOcclusion --remote-debugging-port=${port0 + i}` } });
  p.on("exit", (c) => { if (!procs.done) console.log(name, "EXITED", c); }); procs.push(p);
  for (let n = 0; n < 60; n++) {
    await wait(250);
    let t; try { t = (await (await fetch(`http://127.0.0.1:${port0 + i}/json`)).json()).find((x) => x.type === "page" && /tauri/.test(x.url)); } catch { continue; }
    if (!t) continue;
    const ws = new WebSocket(t.webSocketDebuggerUrl), map = new Map(); let id = 0;
    const cmd = (method, params = {}) => new Promise((r) => { map.set(++id, r); ws.send(JSON.stringify({ id, method, params })); });
    ws.onmessage = (e) => { const m = JSON.parse(e.data);
      if (m.id) { map.get(m.id)?.(m.result); map.delete(m.id); }
      else if (m.method === "Runtime.exceptionThrown") console.log(name, "EXCEPTION", m.params.exceptionDetails.exception?.description);
      else if (m.method === "Log.entryAdded" || m.method === "Runtime.consoleAPICalled") console.log(name, "LOG", JSON.stringify(m.params.entry?.text || m.params.args?.map((a) => a.value || a.description))); };
    await new Promise((r) => (ws.onopen = r)); await cmd("Runtime.enable"); await cmd("Log.enable"); for (let k = 0; k < 40; k++) { const r = await cmd("Runtime.evaluate", { expression: "document.readyState==='complete' && !!document.getElementById('myCode')", returnByValue: true }); if (r.result?.value) break; await wait(100); }
    const js = async (expression) => { const r = await limit(expression, cmd("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true, userGesture: true })); if (r.exceptionDetails) throw new Error(name + ": " + r.exceptionDetails.exception?.description); return r.result.value; };
    const until = async (expr, ms = 20000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await js(expr)) return; await wait(100); } throw new Error(`${name}: timeout ${expr} | ${await js("document.body.innerText.slice(0,300)")}`); };
    const shot = async (f) => { if (process.env.SHOTS) { /* a covered window never answers */ const r = await Promise.race([cmd("Page.captureScreenshot"), wait(2500)]); if (r) fs.writeFileSync(path.join(process.env.SHOTS, f), Buffer.from(r.data, "base64")); else console.log("no picture:", f); } };
    // The first screen asks who one is; programs before 3.2 had a field for it.
    const hello = async (n) => { await until("!!document.body.dataset.view"); await js(`(()=>{const f=document.getElementById('helloForm');if(!f){const e=document.getElementById('name');e.value=${JSON.stringify(n)};return e.onchange?.()}document.getElementById('helloName').value=${JSON.stringify(n)};f.requestSubmit()})()`); await until("document.body.dataset.view==='home'"); };
    const choose = (box, value) => js(`document.querySelector('#${box} [data-value="${value}"]').click()`);
    return { js, until, shot, hello, choose, ws, pid: p.pid, click: (id) => js(`document.getElementById("${id}").click()`) };
  }
  throw new Error("could not attach to " + name);
}
async function end(code) { if (process.env.LOGS) for (const n of fs.readdirSync(tmp)) try { fs.copyFileSync(`${tmp}/${n}/log.txt`, `${process.env.LOGS}/${n}.txt`); } catch {} procs.done = true; for (const p of procs) p.kill(); await wait(1500); try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {} process.exit(code); }
module.exports = { launch, wait, end };
