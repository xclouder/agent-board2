package app.agentboard2.images

import android.app.ActivityManager
import android.app.ApplicationExitInfo
import android.os.Build
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class AndroidDiagnosticsModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("AgentBoardAndroidDiagnostics")

    AsyncFunction("previousExits") {
      val context = appContext.reactContext ?: error("Android context is unavailable")
      val manager = context.getSystemService(ActivityManager::class.java)
      if (Build.VERSION.SDK_INT < 30 || manager == null) emptyList() else {
        manager.getHistoricalProcessExitReasons(context.packageName, 0, 32).mapNotNull { exit ->
          val kind = when (exit.reason) {
            ApplicationExitInfo.REASON_CRASH -> "crash"
            ApplicationExitInfo.REASON_CRASH_NATIVE -> "nativeCrash"
            ApplicationExitInfo.REASON_ANR -> "anr"
            ApplicationExitInfo.REASON_LOW_MEMORY -> "lowMemory"
            else -> return@mapNotNull null
          }
          // Descriptions, traces and process labels may include user data.
          mapOf("at" to exit.timestamp.toDouble(), "kind" to kind)
        }
      }
    }
  }
}
