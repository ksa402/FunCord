// Browsers without a window, for the tests of the site.
const { spawn } = require("child_process"), fs = require("fs"), path = require("path"), assert = require("assert"), os = require("os");
let last = ""; const wait = (ms) => new Promise((r) => setTimeout(r, ms)), procs = [], tmp = path.join(os.tmpdir(), "funcord-web-" + process.pid), PORT = 8300 + (process.pid % 300), site = process.env.SITE || `http://127.0.0.1:${PORT}/`; // SITE: one that is already online
/// The backend with the site, on this computer.
async function backend(...vars) {
  if (process.env.SITE) return;
  const dir = path.join(__dirname, "../server"), p = spawn(process.execPath, [dir + "/node_modules/wrangler/bin/wrangler.js", "dev", "--port", PORT, "--ip", "127.0.0.1", "--inspector-port", PORT + 400, "--persist-to", tmp + "/state", ...vars.flatMap((v) => ["--var", v])], { cwd: dir, stdio: ["ignore", "pipe", "pipe"], windowsHide: true, env: { ...process.env, CI: "1", WRANGLER_SEND_METRICS: "false" } });
  let log = ""; for (const o of [p.stdout, p.stderr]) o.on("data", (d) => (log += d)); procs.push(p);
  for (let i = 0; ; i++) { try { if ((await fetch(site + "health")).ok && (await fetch(site)).ok) return; } catch {} if (i > 200) throw new Error("no server: " + log.slice(-1500)); await wait(200); }
}
async function browser(name, { width = 1180, height = 760, mobile = false, args = [], errors = [] } = {}) {
  let port = 0; const home = path.join(tmp, name), exe = ["C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "C:/Program Files/Google/Chrome/Application/chrome.exe"].find((f) => fs.existsSync(f));
  const p = spawn(exe, ["--headless=new", "--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding", "--disable-features=CalculateNativeWinOcclusion", "--mute-audio", "--no-first-run", "--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", "--autoplay-policy=no-user-gesture-required", "--auto-select-tab-capture-source-by-title=Moving", `--window-size=${width},${height}`, "--user-data-dir=" + home, "--remote-debugging-port=0", ...args, "about:blank"], { stdio: "ignore", windowsHide: true }); procs.push(p);
  let t; for (let i = 0; i < 200 && !t; i++) { await wait(150); try { port = +fs.readFileSync(home + "/DevToolsActivePort", "utf8").split("\n")[0]; t = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((x) => x.type === "page"); } catch {} }
  if (!t) throw new Error("the browser did not start");
  const x = await control(name, port, t.webSocketDebuggerUrl, errors), { cmd } = x;
  await cmd("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: mobile ? 2 : 1, mobile }); await cmd("Emulation.setFocusEmulationEnabled", { enabled: true }); if (mobile) { await cmd("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 }); await cmd("Emulation.setEmulatedMedia", { features: [{ name: "hover", value: "none" }, { name: "pointer", value: "coarse" }] }); }
  p.quit = () => { const gone = new Promise((r) => p.once("exit", r)); cmd("Browser.close"); return gone; };
  return x;
}
/// The app on a connected phone or emulator. Env: ADB=path, APK=file
const adb = (...a) => require("child_process").execFileSync(process.env.ADB || path.join(process.env.LOCALAPPDATA || "", "Android/Sdk/platform-tools/adb.exe"), a, { encoding: "utf8", timeout: 60000 });
async function phone(name, { app = "app.funcord.test", port = PORT + 900, errors = [] } = {}) {
  let pid = ""; for (let i = 0; i < 100 && !pid; i++) { try { pid = adb("shell", "pidof", app).trim(); } catch {} if (!pid) await wait(150); } adb("forward", "tcp:" + port, "localabstract:webview_devtools_remote_" + pid);
  let t; for (let i = 0; i < 100 && !t; i++) { await wait(150); try { t = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((x) => x.type === "page" && x.url.startsWith("https://")); } catch {} }
  if (!t) throw new Error("the app shows no page"); return control(name, port, t.webSocketDebuggerUrl, errors);
}
async function control(name, port, at, errors) {
  const ws = new WebSocket(at), map = new Map(); let id = 0;
  ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id) { map.get(m.id)?.(m.result || {}); map.delete(m.id); } else if (m.method === "Runtime.exceptionThrown") errors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text); else if (m.method === "Log.entryAdded" && m.params.entry.level === "error" && !/sounds\//.test(m.params.entry.url || "")) errors.push(m.params.entry.text); else if (m.method === "Runtime.consoleAPICalled" && ["warning", "error"].includes(m.params.type)) errors.push(m.params.args.map((a) => a.value || a.description).join(" ")); };
  await new Promise((r) => (ws.onopen = r)); const cmd = (method, params = {}) => new Promise((r) => { map.set(++id, r); ws.send(JSON.stringify({ id, method, params })); });
  for (const d of ["Runtime", "Log", "Page"]) await cmd(d + ".enable");
  const js = async (e) => { last = name + ": " + e.slice(0, 200); const r = await cmd("Runtime.evaluate", { expression: e, awaitPromise: true, returnByValue: true, userGesture: true }); if (r.exceptionDetails) throw new Error(`${name}: ${e.slice(0, 120)} -> ${r.exceptionDetails.exception?.description || r.exceptionDetails.exception?.value}`); return r.result?.value; };
  const until = async (e, ms = 15000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await js(e).catch((x) => { if (!/null|undefined/.test(x.message)) throw x; })) return; await wait(60); } throw new Error(`${name}: timeout ${e} | ${await js("document.body.innerText.slice(0,300)")} ${errors.join(" | ")}`); };
  const x = { name, cmd, js, until, errors, port, click: (s) => js(`document.querySelector(${JSON.stringify(s)}).click()`), shot: async (n) => { if (!process.env.SHOTS) return; await wait(350); const r = await cmd("Page.captureScreenshot"); fs.writeFileSync(`${process.env.SHOTS}/${n}.png`, Buffer.from(r.data, "base64")); },
    open: async (at = "") => { await cmd("Page.navigate", { url: at.startsWith("http") ? at : site + at }); await require("./there.cjs")(js, until); },
    tap: async (s) => { const [x, y] = Array.isArray(s) ? s : await js(`(r=>[r.left+r.width/2,r.top+r.height/2])(document.querySelector(${JSON.stringify(s)}).getBoundingClientRect())`); const soon = async (p) => { if (await Promise.race([p.then(() => 0), wait(3000).then(() => 1)])) console.log(name, "the browser did not confirm a touch; the page", await js("'answers'")); }; const down = cmd("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] }); await wait(40); await soon(Promise.all([down, cmd("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] })])); /* a slow computer must not turn a touch into a long one */ await wait(80); },
    hello: async (n) => { await until("document.body.dataset.view==='hello'"); await js("document.getElementById('signIn').hidden||document.getElementById('noAccount').click()"); await js(`document.getElementById('helloName').value=${JSON.stringify(n)};document.getElementById('helloForm').requestSubmit()`); await until("document.body.dataset.view!=='hello'"); },
    /// A page with something moving, for this browser to share
    moving: async () => { await fetch(`http://127.0.0.1:${port}/json/new?` + encodeURIComponent(`data:text/html,<title>Moving</title><body style="margin:0;background:navy"><canvas id=c width=1280 height=720></canvas><script>let n=0;setInterval(()=>{const g=c.getContext('2d');g.fillStyle='hsl('+(n%25360)+',80%25,50%25)';g.fillRect(0,0,1280,720);g.fillStyle='white';g.font='200px sans-serif';g.fillText(++n,400,400)},16)</script>`), { method: "PUT" }); } };
  return x;
}
async function end(code) {
  for (const p of procs) { if (p.quit) await Promise.race([p.quit(), wait(1500)]); if (p.exitCode === null) try { require("child_process").execFileSync("taskkill", ["/PID", p.pid, "/T", "/F"], { stdio: "ignore", timeout: 4000 }); } catch { p.kill(); } }
  await wait(300); try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch {} process.exit(code);
}
setTimeout(() => { console.error("FAIL took too long, at " + last); end(1); }, +process.env.LIMIT || 100_000).unref();
module.exports = { adb, phone, backend, browser, wait, end, site, PORT, tmp };
