package app.funcord

import android.app.*
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo.*
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat

/** Keeps the room going while another app is open, and says so in a notification with a way out. */
class CallService : Service() {
    private var awake: PowerManager.WakeLock? = null
    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, id: Int): Int {
        when (intent?.action) { "leave", "stop-share" -> { asked(intent.action!!); return START_NOT_STICKY } }
        val screen = want.screen
        getSystemService(NotificationManager::class.java).createNotificationChannel(NotificationChannel("room", getString(R.string.channel), NotificationManager.IMPORTANCE_DEFAULT).apply { setSound(null, null); enableVibration(false); setShowBadge(false) }) // among the first, without a sound
        val act = { what: String -> PendingIntent.getService(this, what.hashCode(), Intent(this, CallService::class.java).setAction(what), PendingIntent.FLAG_IMMUTABLE) }
        val open = PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP), PendingIntent.FLAG_IMMUTABLE)
        val note = NotificationCompat.Builder(this, "room").setSmallIcon(R.drawable.small).setColor(0xFFF8C64A.toInt()).setContentTitle(getString(if (screen) R.string.sharing else R.string.in_room)).setContentIntent(open).setOngoing(true).setOnlyAlertOnce(true).setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE).setCategory(NotificationCompat.CATEGORY_CALL)
            .apply { if (screen) addAction(0, getString(R.string.stop_share), act("stop-share")); if (want.room) addAction(0, getString(R.string.leave), act("leave")) }.build()
        var type = 0; if (Build.VERSION.SDK_INT >= 29) { type = FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK; if (screen) type = type or FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION; if (want.mic && Build.VERSION.SDK_INT >= 30) type = type or FOREGROUND_SERVICE_TYPE_MICROPHONE }
        // The microphone may not be claimed while the app is behind another one; the room goes on all the same.
        try { ServiceCompat.startForeground(this, 1, note, type) } catch (e: Exception) { runCatching { ServiceCompat.startForeground(this, 1, note, if (Build.VERSION.SDK_INT >= 29) type and FOREGROUND_SERVICE_TYPE_MICROPHONE.inv() else 0) } }
        if (awake == null) awake = getSystemService(PowerManager::class.java).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "funcord:room").apply { setReferenceCounted(false); acquire(12 * 3600_000L) }
        then?.also { then = null }?.invoke(); if (!want.room && !want.screen) stopSelf()
        return START_NOT_STICKY
    }
    override fun onDestroy() { awake?.release(); awake = null; super.onDestroy() }
    // Swiped away: the page is gone, so is the room.
    override fun onTaskRemoved(root: Intent?) { stopSelf() }

    data class Want(val room: Boolean, val mic: Boolean, val screen: Boolean)
    companion object {
        private var want = Want(false, false, false); private var then: (() -> Unit)? = null
        /** What the person pressed in the notification. */
        var asked: (String) -> Unit = {}
        fun set(from: Context, room: Boolean, mic: Boolean, screen: Boolean, done: (() -> Unit)? = null) {
            val new = Want(room, mic, screen); if (new == want && done == null) return; want = new; then = done
            val i = Intent(from, CallService::class.java); if (room || screen) runCatching { ContextCompat.startForegroundService(from, i) }.onFailure { then = null } else from.stopService(i)
        }
    }
}
