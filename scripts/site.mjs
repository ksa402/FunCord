// Puts the site together from the program's own page (native/ui) and its engine for browsers (web): node scripts/site.mjs [folder] [server]
// `server`: the backend the site speaks to. Without it, the address the site is served from.
import { appendFileSync, cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path"; import { fileURLToPath } from "node:url";
const root = join(dirname(fileURLToPath(import.meta.url)), ".."), out = resolve(process.argv[2] || join(root, "server", "site")), server = process.argv[3] || "same", read = (p) => readFileSync(join(root, p), "utf8");
const { version } = JSON.parse(read("native/tauri.conf.json"));
rmSync(out, { recursive: true, force: true }); mkdirSync(out, { recursive: true });
cpSync(join(root, "native/ui"), out, { recursive: true }); cpSync(join(root, "web"), out, { recursive: true });
const swap = (text, ...pairs) => pairs.reduce((t, [a, b]) => { if (t.split(a).length !== 2) throw new Error("not found once: " + a); return t.replace(a, () => b); }, text);
// Other people's servers may be anywhere, so connections may go to any address, but only encrypted; scripts come from here alone.
const csp = "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; font-src 'self'; img-src 'self' data: blob:; media-src 'self' blob: mediastream:; connect-src 'self' wss: ws://127.0.0.1:*; manifest-src 'self'; worker-src 'self'; form-action 'none'; base-uri 'none'";
writeFileSync(join(out, "index.html"), swap(read("native/ui/index.html"),
  ["<title>FunCord</title>", `<title>FunCord</title>
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover,interactive-widget=resizes-content">
<meta name="description" content="Rooms for sharing screens, voice and camera with friends.">
<meta name="theme-color" content="#16171b"><meta name="color-scheme" content="dark light"><meta name="referrer" content="no-referrer">
<meta name="apple-mobile-web-app-capable" content="yes"><meta name="apple-mobile-web-app-title" content="FunCord"><meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">
<link rel="manifest" href="app.webmanifest"><link rel="icon" href="icon-192.png"><link rel="apple-touch-icon" href="icon-180.png">
<script src="early.js"></script>${process.env.ANDROID ? '\n<script src="android.js"></script>' : ""}`],
  ['<link rel="stylesheet" href="style.css">', '<link rel="stylesheet" href="style.css">\n<link rel="stylesheet" href="web.css">'],
  ['src="app.js"', 'src="engine.js"']));
writeFileSync(join(out, "engine.js"), swap(read("web/engine.js"), ['VERSION = "0.0.0"', `VERSION = "${version}"`]));
writeFileSync(join(out, "server.txt"), server + "\n");
if (!process.env.ANDROID) rmSync(join(out, "android.js"));
else if (process.env.TESTING) appendFileSync(join(out, "android.js"), "window.FUNCORD_TESTING = true;\n");
writeFileSync(join(out, "_headers"), `/*\n  Content-Security-Policy: ${csp}; frame-ancestors 'none'\n  X-Content-Type-Options: nosniff\n  Referrer-Policy: no-referrer\n  Permissions-Policy: camera=(self), microphone=(self), display-capture=(self), geolocation=(), payment=()\n  Cross-Origin-Opener-Policy: same-origin\n`);
console.log(`site ${version} in ${out}, for ${server === "same" ? "the address it is served from" : server}`);
