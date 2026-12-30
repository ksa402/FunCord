package app.funcord

import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageInstaller
import android.net.Uri
import android.os.Build
import android.provider.Settings
import android.util.Log
import androidx.core.content.ContextCompat
import androidx.core.content.IntentCompat
import androidx.core.content.pm.PackageInfoCompat
import org.json.JSONObject
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import kotlin.concurrent.thread

/**
 * New versions of the app: found and fetched on GitHub, then given to Android, which takes them only if the same key
 * signed them as the version installed now.
 */
class Update(private val app: Context, private val part: (Int) -> Unit) {
    @Volatile var busy = false; private set
    @Volatile private var stopped = false
    private var refused: ((String) -> Unit)? = null
    private val action = app.packageName + ".INSTALLED"
    private val heard = object : BroadcastReceiver() {
        override fun onReceive(c: Context, i: Intent) {
            val state = i.getIntExtra(PackageInstaller.EXTRA_STATUS, -999)
            if (state == PackageInstaller.STATUS_PENDING_USER_ACTION) { IntentCompat.getParcelableExtra(i, Intent.EXTRA_INTENT, Intent::class.java)?.let { runCatching { app.startActivity(it) }.onFailure { end("failed") } } ?: end("failed"); return }
            if (state == PackageInstaller.STATUS_SUCCESS) return
            Log.w(MainActivity.TAG, "not installed: $state ${i.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE)}"); end(if (state == PackageInstaller.STATUS_FAILURE_ABORTED) "no" else "failed")
        }
    }
    init { ContextCompat.registerReceiver(app, heard, IntentFilter(action), ContextCompat.RECEIVER_NOT_EXPORTED) }
    fun close() { stopped = true; runCatching { app.unregisterReceiver(heard) } }
    fun stop() { stopped = true }
    private fun end(why: String) { busy = false; refused?.also { refused = null }?.invoke(why) }

    // Only the test version may be told another place.
    private fun home(m: JSONObject) = m.optString("from").takeIf { BuildConfig.TESTING && it.startsWith("http://127.0.0.1:") } ?: "${MainActivity.HOME}/releases/latest/download"
    private fun open(at: String) = (URL(at).openConnection() as HttpURLConnection).apply { connectTimeout = 8000; readTimeout = 15000 }
    private fun key(v: String) = v.split(".").map { it.toInt() }.let { (a, b, c) -> a * 10000 + b * 100 + c }

    /** The version on GitHub, when it is newer than this one. */
    fun newer(m: JSONObject, answer: (Any?) -> Unit) = thread {
        answer(runCatching { JSONObject(open(home(m) + "/latest.json").inputStream.bufferedReader().use { it.readText().take(100_000) }).getString("version").takeIf { key(it) > key(BuildConfig.VERSION_NAME) } }.getOrNull())
    }

    /** Android asks once whether this app may install at all. */
    fun allowed(visit: (Intent, () -> Unit) -> Unit, then: (Boolean) -> Unit) {
        val may = { app.packageManager.canRequestPackageInstalls() }
        if (may()) then(true) else visit(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + app.packageName))) { then(may()) }
    }

    fun get(m: JSONObject, answer: (Any?) -> Unit, fail: (String) -> Unit) {
        if (busy) return fail("busy"); busy = true; stopped = false; refused = fail
        thread {
            val file = File(app.cacheDir, "update.apk")
            try {
                val c = open(home(m) + "/FunCord.apk"); val all = c.contentLengthLong; var got = 0L; var told = -1
                c.inputStream.use { from -> file.outputStream().use { to ->
                    val some = ByteArray(1 shl 16)
                    while (true) {
                        if (stopped) return@thread end("no"); val n = from.read(some); if (n < 0) break
                        to.write(some, 0, n); got += n; check(got < 200_000_000); val now = if (all > 0) (got * 100 / all).toInt() else 0; if (now != told) { told = now; part(now) }
                    }
                } }
                check(all <= 0 || got == all) { "cut off" }
                val info = checkNotNull(app.packageManager.getPackageArchiveInfo(file.path, 0)) { "not an app" }; check(info.packageName == app.packageName) { "another app" }
                check(PackageInfoCompat.getLongVersionCode(info) > BuildConfig.VERSION_CODE) { "not newer" }
                val installer = app.packageManager.packageInstaller; installer.mySessions.forEach { runCatching { installer.abandonSession(it.sessionId) } }
                val how = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL).apply { setAppPackageName(app.packageName); setSize(got); if (Build.VERSION.SDK_INT >= 31) setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED) }
                val id = installer.createSession(how)
                installer.openSession(id).use { s ->
                    s.openWrite("app", 0, got).use { to -> file.inputStream().use { it.copyTo(to) }; s.fsync(to) }
                    if (stopped) { s.abandon(); return@thread end("no") }
                    s.commit(PendingIntent.getBroadcast(app, id, Intent(action).setPackage(app.packageName), PendingIntent.FLAG_UPDATE_CURRENT or if (Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE else 0).intentSender)
                }
                part(101) // from here on it is Android's
            } catch (e: Exception) { Log.w(MainActivity.TAG, "update", e); end("failed") } finally { file.delete() }
        }
    }
}
