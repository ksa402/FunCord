// The page's side of the Android app (android/): what the phone does for it. Only in the app.
if (window.FunCordNative) {
  const port = window.FunCordNative, asks = new Map(), peers = new Map(); let n = 0, now = null;
  const ask = (c, a = {}) => new Promise((ok, no) => { asks.set(++n, [ok, no]); port.postMessage(JSON.stringify({ n, c, ...a })); });
  const on = {
    ice: (m) => peers.get(m.id)?.onicecandidate?.({ candidate: { ...m.candidate, toJSON: () => m.candidate } }), state: (m) => { const p = peers.get(m.id); if (p) { p.connectionState = m.v; p.onconnectionstatechange?.(); } },
    ended: () => now?.onended?.(), "stop-share": () => { const s = document.getElementById("shareButton"); if (s.classList.contains("on")) s.click(); else document.getElementById("stopShare").click(); }, leave: () => document.getElementById("roomLeave").click(),
    "update-part": (m) => window.FunCordUpdate?.(m.part), "signed-in": (m) => window.FunCordBack?.(m.ticket, m.state),
  };
  port.onmessage = ({ data }) => { const m = JSON.parse(data); if (m.e) return on[m.e]?.(m); const a = asks.get(m.n); asks.delete(m.n); if (a) "x" in m ? a[1](m.x) : a[0](m.v); };
  // Looks to screen.js like a browser's own connection, and lives in the app.
  class Peer {
    constructor() { this.id = crypto.randomUUID(); this.connectionState = "new"; this.signalingState = "stable"; peers.set(this.id, this); }
    async setLocalDescription() { const sdp = await ask("offer", { id: this.id }); this.localDescription = { type: "offer", sdp }; this.signalingState = "have-local-offer"; }
    async setRemoteDescription({ sdp }) { await ask("answer", { id: this.id, sdp }); this.remoteDescription = { type: "answer", sdp }; this.signalingState = "stable"; }
    addIceCandidate(c) { return ask("ice", { id: this.id, candidate: c.candidate, mid: c.sdpMid ?? "0", line: c.sdpMLineIndex ?? 0 }); }
    async getStats() { return new Map(((await ask("stats", { id: this.id })) || []).map((s, i) => [i, s])); }
    close() { this.connectionState = "closed"; peers.delete(this.id); ask("hang", { id: this.id }).catch(() => {}); }
  }
  const from = () => (window.FUNCORD_TESTING && localStorage.updateFrom ? { from: localStorage.updateFrom } : {});
  window.FunCordAndroid = {
    share: async (w, h, fps, audio) => { await ask("share", { w, h, fps, audio }); return (now = { stream: null, connect: () => new Peer(), stop: () => { now = null; ask("share-stop"); }, limit: (each) => ask("limit", { each: Math.round(Math.min(each, 12e6)) }).catch(() => {}) }); },
    inRoom: (on) => ask("room", { on }), browse: (url) => ask("browse", { url }), fullscreen: (on) => ask("full", { on }), update: () => ask("update", from()), updateGet: () => ask("update-get", from()), updateStop: () => ask("update-stop"), battery: (what = "") => ask("battery" + what),
  };
  // The phone's back button closes what is open, one thing at a time. False: nothing was, so the app goes to the background.
  window.FunCordKeyBack = () => {
    const box = [...document.querySelectorAll("dialog[open]")].pop(), at = document.body.dataset.view, has = (c) => document.body.classList.contains(c), key = () => dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    if (box) { if (box.id !== "updateBox") box.close(); return true; } if (!document.getElementById("menu").hidden || has("solo") || has("full")) { key(); return true; }
    if (!document.getElementById("chat").hidden) { document.getElementById("chatClose").click(); return true; }
    if (at === "room" && !has("noSide")) { document.getElementById("sideButton").click(); return true; } if (at === "watch") { document.getElementById("leave").click(); return true; } if (at === "direct") { document.getElementById("directBack").click(); return true; } return false;
  };
  const paint = () => { const c = getComputedStyle(document.documentElement).getPropertyValue("--base").trim(), long = c.length === 4 ? "#" + [...c.slice(1)].map((x) => x + x).join("") : c; if (long) ask("look", { color: long, light: document.documentElement.dataset.theme === "light" }); };
  addEventListener("DOMContentLoaded", () => { paint(); new MutationObserver(paint).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] }); });
  Object.assign(window.FUNCORD_WORDS, { upGetting: ["ننزّل {0} الحين. إذا سألك الجوال اضغط «تحديث»، وبعدها افتح التطبيق.", "Downloading {0}. If the phone asks, press Update, then open the app again."], upInstalling: ["نركّب {0}. بعد ما يخلص افتح التطبيق من جديد.", "Installing {0}. Open the app again when it is done."], devBlocked: ["{0} غير مسموح. اسمح له من إعدادات الجوال، التطبيقات، FunCord.", "The {0} is blocked. Allow it in the phone's settings, Apps, FunCord."], withSound: ["مع صوت الجوال", "With the phone's sound"], mineNoView: ["شاشتك معروضة عند الباقين", "The others see your screen"], signWait: ["كمّل الدخول في المتصفح، وارجع هنا.", "Finish signing in in the browser, then come back here."] });
}
