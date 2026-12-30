package app.funcord

import android.annotation.SuppressLint
import android.content.Context
import android.content.Intent
import android.hardware.display.DisplayManager
import android.media.*
import android.media.projection.MediaProjection
import android.os.*
import android.util.DisplayMetrics
import android.util.Log
import android.view.Display
import org.json.JSONArray
import org.json.JSONObject
import org.webrtc.*
import org.webrtc.AudioSource
import org.webrtc.AudioTrack
import org.webrtc.audio.JavaAudioDeviceModule
import kotlin.math.max
import kotlin.math.min

/**
 * The phone's screen, encoded by the phone's own video chip and sent straight to everyone who watches.
 * The page (web/screen.js) does the talking; here is one connection for each viewer, as the page asks for them.
 */
class Share(private val context: Context, consent: Intent, w: Int, h: Int, wanted: Int, sound: Boolean, private val tell: (JSONObject) -> Unit) {
    private val egl = EglBase.create(); private val encoders = PhoneEncoders(egl.eglBaseContext); private val chip = encoders.fast()
    private val long = min(max(w, h), if (chip) 4096 else 1280); private val short = min(min(w, h), if (chip) 2304 else 720); private val fps = min(wanted, if (chip) 60 else 30)
    private val factory: PeerConnectionFactory; private val module: JavaAudioDeviceModule
    private val source: VideoSource; private val video: VideoTrack; private var audio: AudioTrack? = null; private var audioSource: AudioSource? = null
    private val helper: SurfaceTextureHelper; private val capturer: ScreenCapturerAndroid
    private val peers = HashMap<String, PeerConnection>(); private var each = 6_000_000; private var over = false
    private val main = Handler(Looper.getMainLooper()); private var record: AudioRecord? = null; private val sounding = sound
    private val displays = context.getSystemService(DisplayManager::class.java)

    // The picture has the shape of the screen, and turns with it.
    private var shape = 0 to 0
    private fun size(): Pair<Int, Int> {
        val m = DisplayMetrics(); @Suppress("DEPRECATION") displays.getDisplay(Display.DEFAULT_DISPLAY).getRealMetrics(m)
        val k = min(1.0, min(long.toDouble() / max(m.widthPixels, m.heightPixels), short.toDouble() / min(m.widthPixels, m.heightPixels)))
        return ((m.widthPixels * k).toInt() / 2 * 2 to (m.heightPixels * k).toInt() / 2 * 2).also { shape = it }
    }
    private val turned = object : DisplayManager.DisplayListener {
        override fun onDisplayAdded(id: Int) {}
        override fun onDisplayRemoved(id: Int) {}
        override fun onDisplayChanged(id: Int) { if (id != Display.DEFAULT_DISPLAY || over) return; val old = shape; val (w, h) = size(); if (old != shape) capturer.changeCaptureFormat(w, h, fps) }
    }

    init {
        PeerConnectionFactory.initialize(PeerConnectionFactory.InitializationOptions.builder(context).createInitializationOptions())
        // What the phone plays takes the microphone's place: the voices already go through the page.
        module = JavaAudioDeviceModule.builder(context).setAudioSource(MediaRecorder.AudioSource.MIC).setInputSampleRate(RATE).setUseStereoInput(true).setUseHardwareAcousticEchoCanceler(false).setUseHardwareNoiseSuppressor(false)
            .setAudioBufferCallback { buffer, _, _, _, size, time -> fill(buffer, size); time }.createAudioDeviceModule()
        factory = PeerConnectionFactory.builder().setAudioDeviceModule(module).setVideoEncoderFactory(encoders).setVideoDecoderFactory(DefaultVideoDecoderFactory(egl.eglBaseContext)).createPeerConnectionFactory()
        source = factory.createVideoSource(true); video = factory.createVideoTrack("screen", source)
        helper = SurfaceTextureHelper.create("screen", egl.eglBaseContext)
        capturer = ScreenCapturerAndroid(consent, object : MediaProjection.Callback() { override fun onStop() { main.post { if (!over) tell(JSONObject().put("e", "ended")) } } })
        capturer.initialize(helper, context, source.capturerObserver)
        val (cw, ch) = size(); capturer.startCapture(cw, ch, fps)
        if (sounding) { listen(capturer.mediaProjection); if (record != null) { audioSource = factory.createAudioSource(MediaConstraints().apply { for (k in listOf("googEchoCancellation", "googAutoGainControl", "googNoiseSuppression", "googHighpassFilter")) mandatory.add(MediaConstraints.KeyValuePair(k, "false")) }); audio = factory.createAudioTrack("sound", audioSource) } }
        displays.registerDisplayListener(turned, main)
    }

    // ---- The phone's own sound, without the voices of the room ----
    @SuppressLint("MissingPermission")
    private fun listen(projection: MediaProjection?) {
        if (Build.VERSION.SDK_INT < 29 || projection == null) return
        val which = AudioPlaybackCaptureConfiguration.Builder(projection).addMatchingUsage(AudioAttributes.USAGE_MEDIA).addMatchingUsage(AudioAttributes.USAGE_GAME).addMatchingUsage(AudioAttributes.USAGE_UNKNOWN).excludeUid(Process.myUid()).build()
        record = runCatching { AudioRecord.Builder().setAudioFormat(AudioFormat.Builder().setEncoding(AudioFormat.ENCODING_PCM_16BIT).setSampleRate(RATE).setChannelMask(AudioFormat.CHANNEL_IN_STEREO).build()).setBufferSizeInBytes(RATE / 5 * 4).setAudioPlaybackCaptureConfig(which).build().apply { startRecording() } }.onFailure { Log.w(MainActivity.TAG, "sound", it) }.getOrNull()
    }
    private fun fill(buffer: java.nio.ByteBuffer, size: Int) {
        buffer.position(0); val r = record; val got = if (r == null) 0 else max(0, r.read(buffer, size, AudioRecord.READ_NON_BLOCKING))
        buffer.position(got); while (buffer.position() < size) buffer.put(0); buffer.position(0)
    }

    // ---- One connection for each viewer ----
    fun heard(m: JSONObject, answer: (Any?) -> Unit, fail: (String) -> Unit) {
        if (over) return fail("over"); val id = m.optString("id")
        when (m.getString("c")) {
            "offer" -> offer(id, answer, fail)
            "answer" -> peers[id]?.setRemoteDescription(Heard({ answer(null) }, fail), SessionDescription(SessionDescription.Type.ANSWER, m.getString("sdp"))) ?: fail("gone")
            "ice" -> { peers[id]?.addIceCandidate(IceCandidate(m.optString("mid", "0"), m.optInt("line"), m.getString("candidate"))); answer(null) }
            "hang" -> { peers.remove(id)?.dispose(); answer(null) }
            "limit" -> { each = m.getInt("each"); peers.values.forEach(::limit); answer(null) }
            "stats" -> peers[id]?.getStats { r ->
                val list = JSONArray(); for (s in r.statsMap.values) if (s.type == "outbound-rtp" && s.members["kind"] == "video") list.put(JSONObject().put("type", s.type).put("kind", "video").apply { for (k in listOf("bytesSent", "framesSent", "frameWidth", "frameHeight", "framesPerSecond", "encoderImplementation")) s.members[k]?.let { put(k, if (it is java.math.BigInteger) it.toLong() else it) } }); answer(list)
            } ?: answer(JSONArray())
            else -> fail("unknown")
        }
    }
    private fun offer(id: String, answer: (Any?) -> Unit, fail: (String) -> Unit) {
        val how = PeerConnection.RTCConfiguration(listOf(PeerConnection.IceServer.builder(listOf("stun:stun.cloudflare.com:3478", "stun:stun.l.google.com:19302")).createIceServer())).apply { sdpSemantics = PeerConnection.SdpSemantics.UNIFIED_PLAN; bundlePolicy = PeerConnection.BundlePolicy.MAXBUNDLE }
        val pc = factory.createPeerConnection(how, object : Watcher() {
            override fun onIceCandidate(c: IceCandidate) { main.post { tell(JSONObject().put("e", "ice").put("id", id).put("candidate", JSONObject().put("candidate", c.sdp).put("sdpMid", c.sdpMid).put("sdpMLineIndex", c.sdpMLineIndex))) } }
            override fun onConnectionChange(s: PeerConnection.PeerConnectionState) { main.post { tell(JSONObject().put("e", "state").put("id", id).put("v", s.name.lowercase())) } }
        }) ?: return fail("no connection")
        peers.put(id, pc)?.dispose(); pc.setBitrate(null, min(5_000_000, each), null) // clear from the first second; it adapts from there
        val out = RtpTransceiver.RtpTransceiverInit(RtpTransceiver.RtpTransceiverDirection.SEND_ONLY, listOf("screen")); val line = pc.addTransceiver(video, out); audio?.let { pc.addTransceiver(it, out) }
        val codecs = factory.getRtpSenderCapabilities(MediaStreamTrack.MediaType.MEDIA_TYPE_VIDEO).codecs; val good = codecs.filter { it.name.equals("H264", true) && it.parameters["packetization-mode"] == "1" }
        if (good.isEmpty()) Log.w(MainActivity.TAG, "this phone cannot encode H.264: ${codecs.map { it.name }}")
        if (good.isNotEmpty()) line.setCodecPreferences(good + codecs.filter { it.name.lowercase() in setOf("rtx", "red", "ulpfec") })
        pc.createOffer(Heard({ d -> pc.setLocalDescription(Heard({ limit(pc); main.post { answer(d!!.description) } }, fail), d) }, fail), MediaConstraints())
    }
    private fun limit(pc: PeerConnection) { runCatching { for (s in pc.senders) if (s.track()?.kind() == "video") { val p = s.parameters; p.degradationPreference = RtpParameters.DegradationPreference.MAINTAIN_FRAMERATE; for (e in p.encodings) { e.maxBitrateBps = each; e.maxFramerate = fps }; s.parameters = p } } }

    fun close() {
        if (over) return; over = true; displays.unregisterDisplayListener(turned)
        for (p in peers.values) p.dispose(); peers.clear(); runCatching { capturer.stopCapture() }; capturer.dispose(); video.dispose(); source.dispose(); audio?.dispose(); audioSource?.dispose(); helper.dispose()
        factory.dispose(); module.release(); record?.runCatching { stop(); release() }; record = null; egl.release()
    }

    private class Heard(val good: (SessionDescription?) -> Unit, val bad: (String) -> Unit) : SdpObserver {
        override fun onCreateSuccess(d: SessionDescription) = good(d); override fun onSetSuccess() = good(null)
        override fun onCreateFailure(e: String?) = bad(e ?: "sdp"); override fun onSetFailure(e: String?) = bad(e ?: "sdp")
    }
    private open class Watcher : PeerConnection.Observer {
        override fun onSignalingChange(s: PeerConnection.SignalingState?) {}
        override fun onIceConnectionChange(s: PeerConnection.IceConnectionState?) {}
        override fun onIceConnectionReceivingChange(b: Boolean) {}
        override fun onIceGatheringChange(s: PeerConnection.IceGatheringState?) {}
        override fun onIceCandidate(c: IceCandidate) {}
        override fun onIceCandidatesRemoved(c: Array<out IceCandidate>?) {}
        override fun onAddStream(s: MediaStream?) {}
        override fun onRemoveStream(s: MediaStream?) {}
        override fun onDataChannel(c: DataChannel?) {}
        override fun onRenegotiationNeeded() {}
    }
    companion object { const val RATE = 48000 }
}
