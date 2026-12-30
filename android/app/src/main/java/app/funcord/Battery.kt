package app.funcord

import android.annotation.SuppressLint
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.PowerManager
import android.provider.Settings
import org.json.JSONObject

/** Two things end an app behind another one: Android's own battery saver, and on many phones a second one by their maker. */
object Battery {
    private fun power(c: Context) = c.getSystemService(PowerManager::class.java)
    fun now(c: Context): JSONObject = JSONObject().put("free", power(c).isIgnoringBatteryOptimizations(c.packageName)).put("saver", power(c).isPowerSaveMode).put("maker", (Build.MANUFACTURER + " " + Build.BRAND).lowercase())

    @SuppressLint("BatteryLife") // a call must go on while the screen is off
    fun ask(c: Context) = if (power(c).isIgnoringBatteryOptimizations(c.packageName)) Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS) else Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:" + c.packageName))

    // Not one of these is documented by its maker; whichever a phone does not have is passed over, down to the app's own page.
    private val makers = listOf(
        "com.huawei.systemmanager" to ".startupmgr.ui.StartupNormalAppListActivity", "com.huawei.systemmanager" to ".appcontrol.activity.StartupAppControlActivity", "com.huawei.systemmanager" to ".optimize.process.ProtectActivity",
        "com.hihonor.systemmanager" to ".startupmgr.ui.StartupNormalAppListActivity", "com.hihonor.systemmanager" to ".appcontrol.activity.StartupAppControlActivity",
        "com.miui.securitycenter" to "com.miui.permcenter.autostart.AutoStartManagementActivity",
        "com.samsung.android.lool" to "com.samsung.android.sm.battery.ui.BatteryActivity", "com.samsung.android.lool" to "com.samsung.android.sm.ui.battery.BatteryActivity",
        "com.coloros.safecenter" to ".permission.startup.StartupAppListActivity", "com.coloros.safecenter" to ".startupapp.StartupAppListActivity", "com.oppo.safe" to ".permission.startup.StartupAppListActivity",
        "com.oneplus.security" to ".chainlaunch.view.ChainLaunchAppListActivity",
        "com.vivo.permissionmanager" to ".activity.BgStartUpManagerActivity", "com.iqoo.secure" to ".ui.phoneoptimize.BgStartUpManager", "com.iqoo.secure" to ".ui.phoneoptimize.AddWhiteListActivity",
        "com.asus.mobilemanager" to ".powersaver.PowerSaverSettings", "com.transsion.phonemanager" to "com.itel.autobootmanager.activity.AutoBootMgrActivity",
    )
    fun pages(c: Context) = makers.map { (app, page) -> Intent().setComponent(ComponentName(app, if (page.startsWith(".")) app + page else page)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK) } +
        Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + c.packageName))
}
