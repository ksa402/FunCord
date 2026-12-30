// Watching and sharing screens in a browser: the same conversation as native/src/{viewer,host}.rs, with the browser's own
// video. H.264 only, for that is what the Windows program speaks and what phones decode without effort.
import { secure, Signal } from "./talk.js";
const ICE = { iceServers: [{ urls: ["stun:stun.cloudflare.com:3478", "stun:stun.l.google.com:19302"] }], bundlePolicy: "max-bundle" };
const print = (sdp) => sdp.match(/a=fingerprint:.*/)?.[0], wait = (ms) => new Promise((r) => setTimeout(r, ms));
let sound; const audio = () => { sound ||= new AudioContext(); if (sound.state !== "running") sound.resume().catch(() => {}); return sound; };
for (const e of ["pointerdown", "keydown"]) addEventListener(e, () => sound && audio(), true); document.addEventListener("visibilitychange", () => sound && !document.hidden && audio());

export class Viewer {
  constructor({ volume, speaker, ...o }) { Object.assign(this, o); this.level = volume; this.speakerId = speaker; this.now = {}; this.start(); }
  async start() {
    const room = this.room = await secure.share(this.code); if (this.over) return; this.proof = await room.proof(this.device + this.computer); // each device its own: a host keeps one connection for each proof
    this.ui("view-state", "connecting");
    this.signal = new Signal(() => `${this.server}/room/${room.id}/viewer`, ["shoof1"], (m) => this.heard(m)); this.timer = setInterval(() => this.look().catch(() => {}), 1000);
  }
  // In the order it was said: sealing takes longer for some words than for others.
  say(v) { const d = this.room.seal(`viewer>${this.id}`, v); return (this.said = (this.said || Promise.resolve()).then(async () => this.signal.send({ t: "sig", d: await d }))); }
  live() { return this.pc?.connectionState === "connected"; }
  hello(connected) { return this.say({ type: "hello", name: this.name, proof: this.proof, connected, fast: this.fast }); }
  async heard(m) {
    if (m.t === "fatal") { this.hang(); return this.ui("view-fatal", m.code); }
    if (m.t === "welcome") this.id = m.id;
    if (m.t === "welcome" || m.t === "host") {
      this.gone = m.online !== true;
      if (!this.gone) { const on = this.live(); if (!on) this.ui("view-state", "connecting"); return this.hello(on); }
      if (!this.live()) { this.hang(); this.ui("view-state", "waiting"); } return; // if video still flows, the host only lost the server
    }
    if (m.t !== "sig") return; const v = await this.room.unseal(`host>${this.id}`, m.d).catch(() => null); if (!v) return;
    if (typeof v.name === "string") this.ui("host-name", v.name.slice(0, 32));
    if (v.type === "asking") this.ui("view-state", "asking");
    else if (v.type === "bye") { this.hang(); this.ui("view-state", "waiting"); }
    else if (v.type === "offer") {
      if (!this.pc || this.print !== print(v.sdp)) this.link(v.sdp); const pc = this.pc;
      try { await pc.setRemoteDescription({ type: "offer", sdp: v.sdp }); await pc.setLocalDescription(); this.say({ type: "answer", sdp: pc.localDescription.sdp }); for (const c of this.early.splice(0)) await pc.addIceCandidate(c).catch(() => {}); }
      catch (e) { console.warn("offer", e); if (this.pc === pc) this.hang(); }
    } else if (v.type === "ice" && this.pc && v.candidate) { const c = { ...v.candidate, sdpMLineIndex: 0 }; if (this.pc.remoteDescription) await this.pc.addIceCandidate(c).catch(() => {}); else this.early.push(c); }
  }
  link(sdp) {
    this.hang(); this.print = print(sdp); this.early = []; this.since = Date.now(); this.blocked = false; this.still = 0; this.frames = -1; const pc = this.pc = new RTCPeerConnection(ICE), stream = new MediaStream();
    pc.onicecandidate = (e) => { if (e.candidate && this.pc === pc) this.say({ type: "ice", candidate: e.candidate.toJSON() }); };
    pc.ontrack = ({ track, receiver }) => {
      this.wait(receiver); if (track.kind === "video") { stream.addTrack(track); return this.show(stream); }
      const s = new MediaStream([track]), c = this.context = new AudioContext(); this.player = Object.assign(new Audio(), { muted: true, srcObject: s }); this.player.play().catch(() => {}); // without a player some browsers keep the stream still
      this.gain = c.createGain(); this.volume(this.level); c.createMediaStreamSource(s).connect(this.gain).connect(c.destination); c.resume().catch(() => {}); if (this.speakerId) this.speaker(this.speakerId);
    };
    pc.onconnectionstatechange = () => {
      if (this.pc !== pc) return; const st = pc.connectionState;
      if (st === "connected") { this.still = 0; this.lost = 0; if (this.shown) this.ui("view-state", "live"); }
      if (st === "disconnected" || st === "failed") { this.lost ||= Date.now(); this.ui("view-state", "reconnecting"); }
    };
  }
  // Less delay, or time for lost pieces to arrive again.
  wait(r) { try { r.jitterBufferTarget = this.fast ? 0 : 1000; } catch {} }
  mode(fast) { if (fast === this.fast) return; this.fast = fast; for (const r of this.pc?.getReceivers() || []) this.wait(r); this.say({ type: "mode", fast }); }
  volume(v) { this.level = v; if (this.gain) this.gain.gain.value = v / 100; }
  speaker(id) { this.speakerId = id; this.context?.setSinkId?.(id || "").catch(() => {}); }
  async look() {
    const pc = this.pc; if (!pc) return; if (this.context?.state === "suspended" && !document.hidden) this.context.resume().catch(() => {});
    if (pc.connectionState !== "connected" && !this.shown && !this.blocked && Date.now() - this.since > 20_000) { this.blocked = true; this.ui("view-state", "blocked"); }
    const all = [...(await pc.getStats()).values()], v = all.find((r) => r.type === "inbound-rtp" && r.kind === "video"), pair = all.find((r) => r.type === "candidate-pair" && r.nominated && r.state === "succeeded"); if (this.pc !== pc) return;
    if (v) this.now = { fast: this.fast, width: v.frameWidth || 0, height: v.frameHeight || 0, frames: v.framesDecoded || 0, bytes: v.bytesReceived || 0, rtt: (pair?.currentRoundTripTime || 0) * 1000, breaks: v.freezeCount || 0, slow: 0, sound: 0, soundLost: 0, cushion: v.jitterBufferEmittedCount ? (v.jitterBufferDelay / v.jitterBufferEmittedCount) * 1000 : 0 };
    if (v?.framesDecoded > 0 && !this.shown) { this.shown = true; this.ui("view-state", "live"); }
    // Even a still screen is sent ten times a second, so silence means something broke. Browsers rest hidden videos.
    const moving = v && v.bytesReceived !== this.frames; this.frames = v?.bytesReceived; this.still = moving || pc.connectionState !== "connected" ? 0 : this.still + 1;
    if (this.still > 8 || (this.lost && Date.now() - this.lost > (pc.connectionState === "failed" ? 1000 : 20_000)) || pc.connectionState === "closed") { this.hang(); this.ui("view-state", this.gone ? "waiting" : "reconnecting"); if (!this.gone) this.hello(false); }
  }
  hang() { const pc = this.pc; this.pc = null; this.shown = false; this.lost = 0; pc?.close(); this.player?.pause(); this.player = this.gain = null; this.context?.close().catch(() => {}); this.context = null; if (pc) this.show(null); }
  status() { return this.now; }
  stop() { this.over = true; clearInterval(this.timer); this.hang(); this.signal?.stop(); }
}

export class Host {
  /// Lets the person choose what to show. Only right after a press, so nothing may come before it.
  static async ask([width, height, frameRate], audio) {
    const stream = await navigator.mediaDevices.getDisplayMedia({
      video: { width: { max: width }, height: { max: height }, frameRate: { ideal: frameRate, max: frameRate } }, selfBrowserSurface: "exclude", surfaceSwitching: "include", systemAudio: "include", windowAudio: "window",
      audio: audio && { echoCancellation: false, noiseSuppression: false, autoGainControl: false, restrictOwnAudio: true }, // the others must not hear themselves
    });
    return { stream, stop: () => stream.getTracks().forEach((t) => t.stop()), connect: () => { const pc = new RTCPeerConnection(ICE); return pc; } };
  }
  constructor(o) { Object.assign(this, o); this.stream = o.source.stream; this.peers = new Map(); this.banned = new Set(); }
  async start() {
    const room = this.room = await secure.share(this.code), [video] = this.stream?.getVideoTracks() || []; if (video) { video.contentHint = "motion"; video.onended = () => this.ui("host-ended", null); }
    this.source.onended = () => this.ui("host-ended", null);
    this.signal = new Signal(() => `${this.server}/room/${room.id}/host`, ["shoof1", this.token], (m) => this.heard(m));
  }
  say(to, v) { const d = this.room.seal(`host>${to}`, v); return (this.said = (this.said || Promise.resolve()).then(async () => this.signal.send({ t: "sig", to, d: await d }))); }
  async heard(m) {
    if (m.t === "fatal") return this.ui("host-fatal", m.code);
    if (m.t === "viewers") for (const [id, p] of this.peers) if (!m.ids.includes(id) && p.state !== 2) this.remove(id);
    if (m.t === "leave") this.remove(m.id);
    if (m.t !== "sig") return; const v = await this.room.unseal(`viewer>${m.from}`, m.d).catch(() => null), p = this.peers.get(m.from); if (!v) return;
    if (v.type === "hello") {
      if (!secure.isHex(v.proof, 64)) return; if (this.banned.has(v.proof)) return this.signal.send({ t: "kick", to: m.from }); if (p?.state === 2 && v.connected === true) return;
      for (const [id, x] of this.peers) if (x.proof === v.proof) this.remove(id);
      const peer = { id: m.from, name: String(v.name || "").slice(0, 32), proof: v.proof, state: 1, bytes: 0, frames: 0, tries: 0 }; this.peers.set(m.from, peer); await this.connect(peer);
    } else if (v.type === "answer" && p?.pc?.signalingState === "have-local-offer") { await p.pc.setRemoteDescription({ type: "answer", sdp: v.sdp }).catch((e) => console.warn("answer", e)); await this.limits(); for (const c of p.early.splice(0)) await p.pc.addIceCandidate(c).catch(() => {}); }
    else if (v.type === "ice" && p?.pc && v.candidate) { const c = { ...v.candidate, sdpMLineIndex: 0 }; if (p.pc.remoteDescription) await p.pc.addIceCandidate(c).catch(() => {}); else p.early.push(c); }
  }
  async connect(p) {
    p.pc?.close(); p.early = []; p.state = 1; const pc = p.pc = this.source.connect(p), ours = () => this.peers.get(p.id) === p && p.pc === pc;
    if (this.stream) { // the Android app adds its own screen
      for (const t of this.stream.getTracks()) pc.addTransceiver(t, { direction: "sendonly", streams: [this.stream] });
      const video = pc.getTransceivers().find((t) => t.sender.track.kind === "video"), codecs = RTCRtpSender.getCapabilities("video").codecs, h264 = codecs.filter((c) => /h264/i.test(c.mimeType) && /packetization-mode=1/.test(c.sdpFmtpLine || ""));
      if (h264.length) video.setCodecPreferences([...h264, ...codecs.filter((c) => /rtx|red|ulpfec/i.test(c.mimeType))]);
    }
    pc.onicecandidate = (e) => { if (e.candidate && ours()) this.say(p.id, { type: "ice", candidate: e.candidate.toJSON?.() ?? e.candidate }); };
    pc.onconnectionstatechange = () => { if (!ours()) return; const st = pc.connectionState; if (st === "connected") { p.state = 2; p.tries = 0; this.limits(); } else if (st === "failed") this.again(p); else if (st === "disconnected") setTimeout(() => ours() && pc.connectionState === "disconnected" && this.again(p), 5000); };
    setTimeout(() => ours() && p.state === 1 && this.again(p), 25_000);
    await pc.setLocalDescription(); if (ours()) this.say(p.id, { type: "offer", sdp: pc.localDescription.sdp, name: this.name });
  }
  async again(p) { p.state = 3; if (++p.tries > 5) return; await wait(1000); if (this.peers.get(p.id) === p) this.connect(p); }
  // Everyone gets a fair part, and the picture rather becomes softer than slower.
  async limits() {
    const n = Math.max(1, [...this.peers.values()].filter((p) => p.state === 2).length), px = Math.min(this.size[0] * this.size[1], 2560 * 1440), most = Math.min(20e6, (px / 2.07e6) * 10e6), each = Math.max(2.5e6, Math.min(most, 40e6 / n));
    for (const p of this.peers.values()) for (const s of p.pc?.getSenders?.() || []) { if (s.track?.kind !== "video") continue; const q = s.getParameters(); if (!q.encodings?.length) continue; q.degradationPreference = "maintain-framerate"; Object.assign(q.encodings[0], { maxBitrate: each, maxFramerate: this.size[2], priority: "medium" }); await s.setParameters(q).catch(() => {}); }
    this.source.limit?.(each);
  }
  remove(id) { const p = this.peers.get(id); if (p) { this.peers.delete(id); p.pc?.close(); this.limits(); } }
  kick(id) { const p = this.peers.get(id); if (!p) return; this.banned.add(p.proof); this.signal.send({ t: "kick", to: id }); this.remove(id); }
  async status() {
    const video = {}; for (const p of this.peers.values()) if (p.pc?.getStats) for (const r of (await p.pc.getStats()).values()) if (r.type === "outbound-rtp" && r.kind === "video") { p.bytes = r.bytesSent; p.frames = r.framesSent; if (r.frameWidth) Object.assign(video, { width: r.frameWidth, height: r.frameHeight, fps: Math.round(r.framesPerSecond || 0), encoder: r.encoderImplementation }); }
    return { ms: performance.now(), viewers: [...this.peers.values()].map(({ id, name, state, bytes, frames }) => ({ id, name, state, bytes, frames, lite: false })), video };
  }
  stop() { if (this.over) return; this.over = true; const ids = [...this.peers.keys()]; Promise.all(ids.map((id) => this.say(id, { type: "bye" }))).finally(() => { for (const id of ids) { this.peers.get(id)?.pc?.close(); } this.peers.clear(); this.signal?.stop(); }); this.source.stop(); }
}
