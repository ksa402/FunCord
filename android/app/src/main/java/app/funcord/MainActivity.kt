package app.funcord

import android.Manifest.permission.*
import android.annotation.SuppressLint
import android.app.Activity
import android.content.Intent
import android.content.pm.ActivityInfo
import android.content.pm.PackageManager
import android.graphics.Color
import android.media.projection.MediaProjectionManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.util.Log
import android.view.WindowManager
import android.webkit.*
import android.widget.FrameLayout
import androidx.activity.ComponentActivity
import androidx.activity.addCallback
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts.*
import androidx.core.content.ContextCompat
import androidx.core.view.*
import androidx.webkit.*
import org.json.JSONObject

/**
 * The window: the same page as on Windows and on the site, from inside the app. What a page cannot do on a phone is
 * done here for it: showing the phone's own screen, staying in the room while another app is open, and opening the browser.
 */
class MainActivity : ComponentActivity() {
    private lateinit var web: WebView
    private lateinit var frame: FrameLayout
    private var page: JavaScriptReplyProxy? = null
    private var share: Share? = null
    private var inRoom = false
    private var full = false
    private var tint = 0 // the page's own colour, seen round it

    // One question to the person at a time; whoever asked gets the answer.
    private var granted: (() -> Unit)? = null
    private val permissions = registerForActivityResult(RequestMultiplePermissions()) { granted?.also { granted = null }?.invoke() }
    private var chosen: ((Intent?) -> Unit)? = null
    private val screen = registerForActivityResult(StartActivityForResult()) { r -> chosen?.also { chosen = null }?.invoke(r.data?.takeIf { r.resultCode == Activity.RESULT_OK }) }
    private var settled: (() -> Unit)? = null
    private val settings = registerForActivityResult(StartActivityForResult()) { settled?.also { settled = null }?.invoke() }
    private lateinit var update: Update
    private var picture: ValueCallback<Array<Uri>>? = null
    private val pick = registerForActivityResult(GetContent()) { uri -> picture?.onReceiveValue(uri?.let { arrayOf(it) } ?: emptyArray()); picture = null }

    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        enableEdgeToEdge(); WebView.setWebContentsDebuggingEnabled(BuildConfig.TESTING)
        frame = FrameLayout(this); setContentView(frame); frame.setBackgroundColor(getColor(R.color.base))
        ViewCompat.setOnApplyWindowInsetsListener(frame) { v, all ->
            val i = if (full) all.getInsets(WindowInsetsCompat.Type.ime()) else all.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout() or WindowInsetsCompat.Type.ime())
            v.setPadding(i.left, i.top, i.right, i.bottom); WindowInsetsCompat.CONSUMED
        }
        onBackPressedDispatcher.addCallback(this) { web.evaluateJavascript("window.FunCordKeyBack?.()") { if (it != "true") moveTaskToBack(true) } }
        update = Update(this) { part -> runOnUiThread { tell(JSONObject().put("e", "update-part").put("part", part)) } }
        CallService.asked = { what -> runOnUiThread { tell(JSONObject().put("e", what)) } }
        build()
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun build() {
        web = WebView(this); web.setBackgroundColor(Color.TRANSPARENT); web.overScrollMode = WebView.OVER_SCROLL_NEVER; frame.addView(web, 0)
        web.settings.apply { javaScriptEnabled = true; domStorageEnabled = true; mediaPlaybackRequiresUserGesture = false; allowFileAccess = false; allowContentAccess = false; setSupportZoom(false); textZoom = 100; javaScriptCanOpenWindowsAutomatically = false }
        val files = WebViewAssetLoader.Builder().addPathHandler("/", WebViewAssetLoader.PathHandler { path -> if (".." in path) null else file(path.ifEmpty { "index.html" }) }).build()
        web.webViewClient = object : WebViewClient() {
            // Nothing but the page inside the app is ever loaded here; every other address opens in the browser.
            override fun shouldInterceptRequest(view: WebView, r: WebResourceRequest) = files.shouldInterceptRequest(r.url) ?: WebResourceResponse("text/plain", "utf-8", 403, "no", emptyMap(), "".byteInputStream())
            override fun shouldOverrideUrlLoading(view: WebView, r: WebResourceRequest): Boolean { if (r.url.host == HOST) return false; browse(r.url); return true }
            override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean { Log.w(TAG, "the page ended, crash=${detail.didCrash()}"); endShare(); setRoom(false); frame.removeView(web); web.destroy(); page = null; build(); return true }
        }
        web.webChromeClient = object : WebChromeClient() {
            override fun onPermissionRequest(r: PermissionRequest) {
                if (r.origin.host != HOST) return r.deny()
                val want = r.resources.mapNotNull { mapOf(PermissionRequest.RESOURCE_AUDIO_CAPTURE to RECORD_AUDIO, PermissionRequest.RESOURCE_VIDEO_CAPTURE to CAMERA)[it] }
                ask(want) { if (want.isNotEmpty() && want.all(::may)) { r.grant(r.resources); if (RECORD_AUDIO in want) service() } else r.deny() }
            }
            override fun onShowFileChooser(view: WebView, done: ValueCallback<Array<Uri>>, how: FileChooserParams): Boolean { picture?.onReceiveValue(null); picture = done; pick.launch("image/*"); return true }
            override fun onConsoleMessage(m: ConsoleMessage): Boolean { if (BuildConfig.TESTING) Log.i(TAG, "${m.messageLevel()} ${m.message()} ${m.sourceId()}:${m.lineNumber()}"); return true }
        }
        WebViewCompat.addWebMessageListener(web, "FunCordNative", setOf("https://$HOST")) { _, message, _, main, reply -> if (main) { page = reply; message.data?.let { heard(JSONObject(it)) } } }
        web.loadUrl("https://$HOST/")
    }

    private fun file(path: String): WebResourceResponse? {
        val kind = mapOf("html" to "text/html", "js" to "text/javascript", "wasm" to "application/wasm", "css" to "text/css", "png" to "image/png", "woff2" to "font/woff2", "txt" to "text/plain", "mp3" to "audio/mpeg", "webmanifest" to "application/manifest+json")[path.substringAfterLast('.')] ?: return null
        return try { WebResourceResponse(kind, "utf-8", assets.open("page/$path")) } catch (_: Exception) { null }
    }

    private fun tell(m: JSONObject) { page?.postMessage(m.toString()) }

    // ---- What the page asks for ----
    private fun heard(m: JSONObject) {
        val n = m.optInt("n"); val answer = { v: Any? -> runOnUiThread { tell(JSONObject().put("n", n).put("v", v ?: JSONObject.NULL)) } }; val fail = { why: String -> runOnUiThread { tell(JSONObject().put("n", n).put("x", why)) } }
        when (m.getString("c")) {
            "room" -> { setRoom(m.getBoolean("on")); answer(null) }
            "browse" -> answer(browse(Uri.parse(m.getString("url"))))
            "full" -> { fullscreen(m.getBoolean("on")); answer(m.getBoolean("on")) }
            "look" -> { look(m.getString("color"), m.getBoolean("light")); answer(null) }
            "update" -> update.newer(m, answer)
            "update-get" -> update.allowed({ page, then -> if (!visit(page, then)) then() }) { ok -> if (ok) update.get(m, answer, fail) else fail("blocked") }
            "update-stop" -> { update.stop(); answer(null) }
            "battery" -> answer(Battery.now(this))
            "battery-ask" -> if (!visit(Battery.ask(this)) { answer(Battery.now(this)) }) fail("no")
            "battery-maker" -> answer(Battery.pages(this).any { runCatching { startActivity(it) }.isSuccess })
            "share" -> begin(m, answer, fail)
            "share-stop" -> { endShare(); answer(null) }
            else -> share?.heard(m, answer, fail) ?: fail("not sharing")
        }
    }
    private fun browse(url: Uri): Boolean = (url.scheme == "https" || (BuildConfig.TESTING && url.host == "127.0.0.1")).let { ok -> ok && runCatching { startActivity(Intent(Intent.ACTION_VIEW, url).addCategory(Intent.CATEGORY_BROWSABLE)) }.isSuccess }

    /** Opens a page of the phone's settings, and goes on when the person comes back. */
    private fun visit(page: Intent, then: () -> Unit): Boolean { settled = then; return runCatching { settings.launch(page) }.onFailure { settled = null }.isSuccess }

    private fun may(p: String) = ContextCompat.checkSelfPermission(this, p) == PackageManager.PERMISSION_GRANTED
    private fun ask(list: List<String>, then: () -> Unit) { val need = list.filterNot(::may); if (need.isEmpty() || granted != null) return then(); granted = then; permissions.launch(need.toTypedArray()) }

    // In a room the app stays awake in the background, with a notification that says so. Outside of one it does nothing there.
    private fun setRoom(on: Boolean) {
        inRoom = on; if (!on) endShare()
        if (on) { window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON); if (Build.VERSION.SDK_INT >= 33) ask(listOf(POST_NOTIFICATIONS)) { service() } else service() } else { window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON); service() }
    }
    private fun service() { CallService.set(this, inRoom, inRoom && may(RECORD_AUDIO), share != null) }

    private fun begin(m: JSONObject, answer: (Any?) -> Unit, fail: (String) -> Unit) {
        endShare(); val sound = m.getBoolean("audio") && Build.VERSION.SDK_INT >= 29
        ask(if (sound) listOf(RECORD_AUDIO) else emptyList()) {
            chosen = { data ->
                if (data == null) fail("no") else CallService.set(this, inRoom, inRoom && may(RECORD_AUDIO), true) {
                    // Android gives the screen only to an app whose notification already says so.
                    try { share = Share(applicationContext, data, m.getInt("w"), m.getInt("h"), m.getInt("fps"), sound && may(RECORD_AUDIO)) { e -> runOnUiThread { if (e.optString("e") == "ended") endShare(); tell(e) } }; answer(true) } catch (e: Exception) { Log.w(TAG, "share", e); endShare(); fail("no") }
                }
            }
            runCatching { screen.launch(getSystemService(MediaProjectionManager::class.java).createScreenCaptureIntent()) }.onFailure { chosen = null; fail("no") }
        }
    }
    private fun endShare() { val s = share ?: return; share = null; s.close(); service() }

    private fun fullscreen(on: Boolean) {
        full = on; frame.setBackgroundColor(if (on || tint == 0) Color.BLACK else tint); val bars = WindowCompat.getInsetsController(window, frame)
        if (on) { bars.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE; bars.hide(WindowInsetsCompat.Type.systemBars()); requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE } else { bars.show(WindowInsetsCompat.Type.systemBars()); requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED }
        if (Build.VERSION.SDK_INT >= 28) window.attributes = window.attributes.apply { layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES }
        ViewCompat.requestApplyInsets(frame)
    }
    private fun look(color: String, light: Boolean) { tint = Color.parseColor(color); if (!full) frame.setBackgroundColor(tint); WindowCompat.getInsetsController(window, frame).apply { isAppearanceLightStatusBars = light; isAppearanceLightNavigationBars = light } }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent); val u = intent.data ?: return
        if (u.scheme == "funcord" && u.host == "signed-in") tell(JSONObject().put("e", "signed-in").put("ticket", u.getQueryParameter("ticket")).put("state", u.getQueryParameter("state")))
    }
    // Behind another app and in no room: the page rests, and uses no battery.
    override fun onStop() { super.onStop(); if (!inRoom && chosen == null && settled == null && !update.busy) web.onPause() }
    override fun onStart() { super.onStart(); web.onResume() }
    override fun onDestroy() { update.close(); CallService.asked = {}; inRoom = false; endShare(); service(); web.destroy(); super.onDestroy() }

    companion object { const val HOST = WebViewAssetLoader.DEFAULT_DOMAIN; const val TAG = "FunCord"; const val HOME = "https://github.com/ksa402/FunCord" }
}
