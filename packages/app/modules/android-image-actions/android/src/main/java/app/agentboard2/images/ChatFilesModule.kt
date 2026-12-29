package app.agentboard2.images

import android.app.Dialog
import android.content.ContentValues
import android.content.Context
import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.ColorDrawable
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import android.text.TextUtils
import android.util.Base64
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.view.WindowInsetsController
import android.view.WindowManager
import android.webkit.MimeTypeMap
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.LinearLayout
import android.widget.TextView
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewStartUpConfig
import expo.modules.kotlin.Promise
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File
import java.io.OutputStream
import java.io.RandomAccessFile
import java.security.MessageDigest
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.UUID
import java.util.concurrent.ForkJoinPool
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

class ChatFilesModule : Module() {
  private fun part(key: String): File {
    val context = appContext.reactContext ?: error("Android context unavailable")
    val folder = File(context.noBackupFilesDir, "chat-downloads")
    folder.mkdirs()
    val id = MessageDigest.getInstance("SHA-256").digest(key.toByteArray()).joinToString("") { "%02x".format(it) }
    return File(folder, id)
  }

  private fun revision(file: File) = File(file.parentFile, file.name + ".revision")

  private fun complete(key: String, version: String, size: Double): File {
    val file = part(key)
    check(file.isFile && file.length().toDouble() == size && revision(file).readText() == version) { "文件未下载完整" }
    return file
  }

  @androidx.annotation.OptIn(WebViewCompat.ExperimentalAsyncStartUp::class)
  override fun definition() = ModuleDefinition {
    Name("AgentBoardChatFiles")

    AsyncFunction("partial") { key: String ->
      val file = part(key)
      // Reclaim abandoned partials and reports left in the preview cache.
      val stale = System.currentTimeMillis() - 7L * 24 * 60 * 60 * 1000
      file.parentFile?.listFiles()?.forEach { candidate ->
        if (candidate.name.length == 64 && candidate.lastModified() < stale && candidate.delete()) {
          revision(candidate).delete()
        }
      }
      val version = revision(file).takeIf { it.isFile }?.readText()
      if (version != null && file.isFile) mapOf("revision" to version, "offset" to file.length().toDouble()) else null
    }

    AsyncFunction("reset") { key: String ->
      val file = part(key)
      file.delete()
      revision(file).delete()
      check(!file.exists() && !revision(file).exists())
    }

    AsyncFunction("append") { key: String, version: String, offset: Double, bytes: Int, data: String ->
      val file = part(key)
      val block = Base64.decode(data, Base64.NO_WRAP)
      require(block.size == bytes && version.matches(Regex("[a-f0-9]{64}")))
      if (offset == 0.0) {
        check(!file.exists() || file.delete())
        revision(file).writeText(version)
      }
      check(revision(file).readText() == version)
      RandomAccessFile(file, "rw").use { out ->
        check(out.length().toDouble() == offset) { "下载位置已变化，请重新打开" }
        out.seek(out.length())
        try { out.write(block) } catch (e: Exception) {
          out.setLength(offset.toLong())
          throw e
        }
      }
    }

    AsyncFunction("save") { key: String, version: String, size: Double, name: String ->
      val file = complete(key, version, size)
      require(name.isNotBlank() && name != "." && name != ".." && name.none { it == '/' || it == '\\' || it.isISOControl() })
      val context = appContext.reactContext ?: error("Android context unavailable")
      val destination = saveDownload(context, name) { out ->
        file.inputStream().use { check(it.copyTo(out) == size.toLong()) }
      }
      file.delete()
      revision(file).delete()
      destination
    }

    AsyncFunction("exportReply") Coroutine { html: String, format: String ->
      require(format == "html" || format == "png")
      val activity = appContext.currentActivity ?: error("Android activity unavailable")
      val date = SimpleDateFormat("yyyy-MM-dd", Locale.ROOT).format(Date())
      val name = "问答-$date-${UUID.randomUUID().toString().take(8)}.$format"
      val image = if (format == "png") renderReply(activity, html) else null
      try {
        withContext(Dispatchers.IO) {
          saveDownload(activity, name) { out ->
            if (image == null) out.write(html.toByteArray())
            else check(image.compress(Bitmap.CompressFormat.PNG, 100, out)) { "无法生成 PNG" }
          }
        }
      } finally {
        image?.recycle()
      }
    }

    AsyncFunction("preparePreview") { promise: Promise ->
      val context = appContext.reactContext ?: error("Android context unavailable")
      val config = WebViewStartUpConfig.Builder(ForkJoinPool.commonPool()).build()
      WebViewCompat.startUpWebView(context.applicationContext, config) { promise.resolve(null) }
    }

    AsyncFunction("preview") { key: String, version: String, size: Double, name: String ->
      val file = complete(key, version, size)
      val activity = appContext.currentActivity ?: error("Android activity unavailable")
      val dialog = Dialog(activity, android.R.style.Theme_Material_Light_NoActionBar)
      val ctx = dialog.context
      val density = ctx.resources.displayMetrics.density
      fun dp(value: Int) = (value * density + 0.5f).toInt()

      val bgColor = Color.WHITE
      val inkColor = Color.parseColor("#1B2134")
      val accentColor = Color.parseColor("#4A49C7")
      val accentSoft = Color.parseColor("#EEEDFF")
      val edgeColor = Color.parseColor("#E1E5EF")

      val layout = LinearLayout(ctx).apply {
        orientation = LinearLayout.VERTICAL
        setBackgroundColor(bgColor)
        fitsSystemWindows = true
        if (Build.VERSION.SDK_INT >= 29) isForceDarkAllowed = false
      }
      val bar = LinearLayout(ctx).apply {
        orientation = LinearLayout.HORIZONTAL
        gravity = Gravity.CENTER_VERTICAL
        setBackgroundColor(bgColor)
        minimumHeight = dp(52)
        setPadding(dp(16), dp(6), dp(12), dp(6))
      }
      bar.addView(TextView(ctx).apply {
        text = name
        maxLines = 1
        ellipsize = TextUtils.TruncateAt.MIDDLE
        setTextColor(inkColor)
        setTextSize(TypedValue.COMPLEX_UNIT_SP, 15f)
        typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
        setPadding(0, 0, dp(12), 0)
      }, LinearLayout.LayoutParams(0, WRAP_CONTENT, 1f))
      bar.addView(TextView(ctx).apply {
        text = "关闭"
        contentDescription = "关闭"
        setTextColor(accentColor)
        setTextSize(TypedValue.COMPLEX_UNIT_SP, 14f)
        typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
        gravity = Gravity.CENTER
        background = GradientDrawable().apply {
          setColor(accentSoft)
          cornerRadius = dp(18).toFloat()
        }
        minHeight = dp(34)
        minWidth = dp(56)
        setPadding(dp(14), dp(6), dp(14), dp(6))
        isClickable = true
        isFocusable = true
        setOnClickListener { dialog.dismiss() }
      }, LinearLayout.LayoutParams(WRAP_CONTENT, WRAP_CONTENT))
      layout.addView(bar, LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT))
      layout.addView(View(ctx).apply { setBackgroundColor(edgeColor) }, LinearLayout.LayoutParams(MATCH_PARENT, maxOf(1, dp(1))))
      // Serve only this report. No file://, network access, app bridge or navigation.
      val url = "https://report.invalid/" + version + ".html"
      val web = WebView(ctx).apply {
        setBackgroundColor(bgColor)
        settings.allowFileAccess = false
        settings.allowContentAccess = false
        settings.blockNetworkLoads = true
        // Only inline scripts in the sandboxed report, with no native bridge.
        settings.javaScriptEnabled = true
        settings.setSupportZoom(true)
        settings.builtInZoomControls = true
        settings.displayZoomControls = false
        settings.useWideViewPort = true
        settings.loadWithOverviewMode = true
        webViewClient = object : WebViewClient() {
          override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest) = true
          override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse {
            if (!request.isForMainFrame || request.url.toString() != url) return WebResourceResponse("text/plain", "UTF-8", null)
            return WebResourceResponse("text/html", "UTF-8", 200, "OK", mapOf(
              "Content-Security-Policy" to "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'; form-action 'none'",
              "Cache-Control" to "no-store"
            ), file.inputStream())
          }
        }
      }
      layout.addView(web, LinearLayout.LayoutParams(MATCH_PARENT, 0, 1f))
      dialog.setContentView(layout)
      dialog.window?.apply {
        setLayout(MATCH_PARENT, MATCH_PARENT)
        setBackgroundDrawable(ColorDrawable(bgColor))
        addFlags(WindowManager.LayoutParams.FLAG_DRAWS_SYSTEM_BAR_BACKGROUNDS)
        @Suppress("DEPRECATION")
        clearFlags(WindowManager.LayoutParams.FLAG_TRANSLUCENT_STATUS)
        @Suppress("DEPRECATION")
        statusBarColor = bgColor
        @Suppress("DEPRECATION")
        navigationBarColor = bgColor
        if (Build.VERSION.SDK_INT >= 29) {
          @Suppress("DEPRECATION")
          isStatusBarContrastEnforced = false
          isNavigationBarContrastEnforced = false
        }
      }
      dialog.setOnDismissListener { layout.removeView(web); web.destroy() }
      dialog.show()
      if (Build.VERSION.SDK_INT >= 30) {
        val light = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS or
          WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS
        (dialog.window?.insetsController ?: layout.windowInsetsController)?.setSystemBarsAppearance(light, light)
      } else if (Build.VERSION.SDK_INT >= 23) {
        @Suppress("DEPRECATION")
        dialog.window?.decorView?.systemUiVisibility = View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR
      }
      web.loadUrl(url)
    }.runOnQueue(Queues.MAIN)
  }
}

private fun saveDownload(context: Context, name: String, write: (OutputStream) -> Unit): String {
  return if (Build.VERSION.SDK_INT >= 29) {
    val resolver = context.contentResolver
    val values = ContentValues().apply {
      put(MediaStore.MediaColumns.DISPLAY_NAME, name)
      put(MediaStore.MediaColumns.MIME_TYPE, MimeTypeMap.getSingleton().getMimeTypeFromExtension(name.substringAfterLast('.').lowercase()) ?: "application/octet-stream")
      put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/AgentBoard2")
      put(MediaStore.MediaColumns.IS_PENDING, 1)
    }
    val uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values) ?: error("无法创建下载文件")
    try {
      resolver.openOutputStream(uri)?.use(write) ?: error("无法写入下载目录")
      values.clear()
      values.put(MediaStore.MediaColumns.IS_PENDING, 0)
      check(resolver.update(uri, values, null, null) == 1)
      val actual = resolver.query(uri, arrayOf(MediaStore.MediaColumns.DISPLAY_NAME), null, null, null)?.use {
        if (it.moveToFirst()) it.getString(0) else null
      }
      "Download/AgentBoard2/" + (actual ?: name)
    } catch (e: Exception) {
      resolver.delete(uri, null, null)
      throw e
    }
  } else {
    val folder = context.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS) ?: error("无法访问下载目录")
    val target = File(folder, name)
    check(target.createNewFile()) { "文件已存在" }
    try {
      target.outputStream().use(write)
      target.absolutePath
    } catch (e: Exception) {
      target.delete()
      throw e
    }
  }
}
