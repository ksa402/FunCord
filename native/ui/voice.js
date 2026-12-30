// One's own voice on its way out: noise taken out, silence kept silent, and a colour of one's own. Every part is there
// only while it is wanted: with everything off the microphone goes out as it is, and nothing runs.
const COLOURS = { // [kind of filter, Hz, dB, width]
  clear: [["highpass", 90], ["peaking", 300, -2.5, 1], ["peaking", 3200, 3.5, 0.9], ["highshelf", 8000, 2.5]],
  warm: [["lowshelf", 180, 3.5], ["peaking", 2800, -1.5, 1], ["highshelf", 7500, -2]],
  deep: [["lowshelf", 140, 7], ["peaking", 900, -2, 1]],
  podcast: [["highpass", 75], ["lowshelf", 150, 3], ["peaking", 350, -2, 1], ["peaking", 3500, 3, 1], "even"],
  radio: [["highpass", 400], ["lowpass", 3200], ["peaking", 1500, 5, 1], "even"],
};
export const COLOUR_NAMES = Object.keys(COLOURS);
const stored = (key) => localStorage.getItem(key) || "";
export const LOWEST = -100; // the far end of the scale: everything passes
export const wanted = () => ({ limit: stored("gate") !== "off" ? "auto" : Math.max(LOWEST, Math.min(0, Number(stored("gateAt") || -50))), clean: stored("clean") === "on", colour: COLOURS[stored("colour")] ? stored("colour") : "" });
let engine = null; const ready = new WeakMap();
const engineBytes = () => (engine ||= fetch("gtcrn.wasm").then((r) => { if (!r.ok) throw new Error("gtcrn"); return r.arrayBuffer(); }).catch((e) => { engine = null; throw e; }));

/// Null when nothing has to be done. `watch` hears { level, limit, open } many times a second.
export async function line(sound, track, volume, watch) {
  const w = wanted(), gate = w.clean || w.limit !== LOWEST || !!watch; if (!gate && !w.colour && volume === 100) return null;
  let work = null;
  if (gate) try {
    if (!ready.has(sound)) ready.set(sound, sound.audioWorklet.addModule("voice-worklet.js"));
    await ready.get(sound); const bytes = w.clean ? await engineBytes() : null; if (sound.state === "closed") return null;
    work = new AudioWorkletNode(sound, "funcord-voice", { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1], channelCount: 1, channelCountMode: "explicit", processorOptions: { limit: w.limit, clean: w.clean, engine: bytes, watch: !!watch } });
    work.port.onmessage = ({ data }) => { if (data.failed) console.warn("voice", data.failed); watch?.(data); };
  } catch (e) { // the room was left meanwhile; or an old browser: the voice goes out without it
    ready.delete(sound); await new Promise((r) => setTimeout(r, 50)); if (sound.state === "closed") return null; console.warn("voice", e);
  }
  const source = sound.createMediaStreamSource(new MediaStream([track])), gain = sound.createGain(), end = sound.createMediaStreamDestination(); gain.gain.value = volume / 100;
  const parts = [source, ...(work ? [work] : []), gain, ...(COLOURS[w.colour] || []).map((c) => {
    if (c === "even") return new DynamicsCompressorNode(sound, { threshold: -26, ratio: 3.5, knee: 12, attack: 0.004, release: 0.18 });
    const [type, frequency, dB = 0, Q = 0.7] = c; return new BiquadFilterNode(sound, { type, frequency, gain: dB, Q });
  })];
  parts.reduce((a, b) => a.connect(b)); const last = parts.at(-1); last.connect(end);
  return { track: end.stream.getAudioTracks()[0], last, hear: (on) => { try { if (on) last.connect(sound.destination); else last.disconnect(sound.destination); } catch {} }, volume: (v) => { gain.gain.value = v / 100; }, limit: () => work?.port.postMessage({ limit: wanted().limit }), close() { work?.port.postMessage({ end: true }); for (const p of parts) p.disconnect(); } };
}
