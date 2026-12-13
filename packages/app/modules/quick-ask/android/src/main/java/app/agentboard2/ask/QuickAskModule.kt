package app.agentboard2.ask

import android.accessibilityservice.AccessibilityService
import android.app.KeyguardManager
import android.app.PendingIntent
import android.app.StatusBarManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.graphics.drawable.Icon
import android.os.Build
import android.provider.Settings
import android.service.quicksettings.TileService
import android.view.KeyEvent
import android.view.Window
import android.view.accessibility.AccessibilityEvent
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.functions.Queues

private const val ASK = "app.agentboard2.QUICK_ASK"
private fun Context.askIntent() = requireNotNull(packageManager.getLaunchIntentForPackage(packageName))
  .setAction(ASK).setFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP)
private fun Context.prefs() = getSharedPreferences("quick-ask", Context.MODE_PRIVATE)

class AskTile : TileService() {
  @Suppress("DEPRECATION")
  override fun onClick() {
    super.onClick()
    unlockAndRun {
      if (Build.VERSION.SDK_INT >= 34) {
        startActivityAndCollapse(PendingIntent.getActivity(this, 0, askIntent(),
          PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE))
      } else startActivityAndCollapse(askIntent())
    }
  }
}

private class DoublePress {
  private var previous = 0L

  fun matches(event: KeyEvent): Boolean {
    if (event.keyCode != KeyEvent.KEYCODE_VOLUME_DOWN || event.action != KeyEvent.ACTION_DOWN) return false
    if (event.repeatCount > 0) {
      previous = 0
      return false
    }
    val matched = previous != 0L && event.eventTime - previous in 1L..400L
    previous = if (matched) 0 else event.eventTime
    return matched
  }
}

class AskKeys : AccessibilityService() {
  companion object { var active: AskKeys? = null; private set }
  private val press = DoublePress()
  override fun onServiceConnected() { active = this }
  override fun onDestroy() { active = null; super.onDestroy() }
  override fun onAccessibilityEvent(event: AccessibilityEvent?) {}
  override fun onInterrupt() {}
  override fun onKeyEvent(event: KeyEvent): Boolean {
    if (event.keyCode == KeyEvent.KEYCODE_VOLUME_DOWN && !QuickAskModule.foreground &&
      prefs().getBoolean("volume", false) && !getSystemService(KeyguardManager::class.java).isKeyguardLocked &&
      press.matches(event)) {
      startActivity(askIntent())
    }
    return false
  }
}

class QuickAskModule : Module() {
  companion object { var foreground = false; private set }
  private var original: Window.Callback? = null
  private var wrapper: Window.Callback? = null
  private var hooked: Window? = null
  private var pending = false

  private fun attach() {
    val activity = appContext.currentActivity ?: return
    foreground = true
    val window = activity.window
    if (hooked === window || !activity.prefs().getBoolean("volume", false)) return
    val callback = window.callback ?: return
    original = callback
    hooked = window
    wrapper = object : Window.Callback by callback {
      private val press = DoublePress()
      override fun dispatchKeyEvent(event: KeyEvent): Boolean {
        if (press.matches(event)) { pending = true; sendEvent("openAsk") }
        return callback.dispatchKeyEvent(event)
      }
    }
    window.callback = wrapper
  }

  private fun detach() {
    hooked?.let { if (it.callback === wrapper) it.callback = original }
    hooked = null
    original = null
    wrapper = null
  }

  override fun definition() = ModuleDefinition {
    Name("AgentBoardQuickAsk")
    Events("openAsk")
    OnActivityEntersForeground { attach() }
    OnActivityEntersBackground { foreground = false; detach() }
    OnNewIntent { intent ->
      if (intent.action == ASK) {
        intent.action = Intent.ACTION_MAIN
        pending = true
        sendEvent("openAsk")
      }
    }
    AsyncFunction("takeRequest") {
      attach()
      val intent = appContext.currentActivity?.intent
      val result = pending || intent?.action == ASK
      pending = false
      if (intent?.action == ASK) intent.action = Intent.ACTION_MAIN
      result
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("volume") { enabled: Boolean? ->
      val activity = requireNotNull(appContext.currentActivity)
      if (enabled != null) {
        activity.prefs().edit().putBoolean("volume", enabled).apply()
        if (enabled) attach() else {
          detach()
          AskKeys.active?.disableSelf()
        }
      }
      mapOf("enabled" to activity.prefs().getBoolean("volume", false), "background" to (AskKeys.active != null))
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("accessibility") {
      requireNotNull(appContext.currentActivity).startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS))
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("addTile") { promise: expo.modules.kotlin.Promise ->
      val activity = requireNotNull(appContext.currentActivity)
      if (Build.VERSION.SDK_INT >= 33) {
        activity.getSystemService(StatusBarManager::class.java).requestAddTileService(
          ComponentName(activity, AskTile::class.java), activity.getString(R.string.ask_tile),
          Icon.createWithResource(activity, R.drawable.ic_ask_tile), activity.mainExecutor
        ) { result -> promise.resolve(result == StatusBarManager.TILE_ADD_REQUEST_RESULT_TILE_ADDED ||
          result == StatusBarManager.TILE_ADD_REQUEST_RESULT_TILE_ALREADY_ADDED) }
      } else promise.resolve(false)
    }.runOnQueue(Queues.MAIN)
  }
}
