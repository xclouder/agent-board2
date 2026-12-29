package app.agentboard2.images

import android.app.Activity
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.view.View
import android.view.ViewGroup
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.core.view.doOnLayout
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull

private const val WIDTH = 1080
private const val MAX_HEIGHT = 14400

// Page load alone doesn't guarantee the next draw contains the document.
private suspend fun WebView.awaitDraw() {
  val ready = CompletableDeferred<Unit>()
  doOnLayout {
    postVisualStateCallback(0, object : WebView.VisualStateCallback() {
      override fun onComplete(requestId: Long) { ready.complete(Unit) }
    })
  }
  ready.await()
}

internal suspend fun renderReply(activity: Activity, html: String): Bitmap = withContext(Dispatchers.Main) {
  val root = activity.findViewById<ViewGroup>(android.R.id.content)
  val web = object : WebView(activity) {
    fun pageHeight() = computeVerticalScrollRange()
  }
  try {
    val loaded = CompletableDeferred<Unit>()
    web.apply {
      alpha = 0f
      importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
      isFocusable = false
      isVerticalScrollBarEnabled = false
      isHorizontalScrollBarEnabled = false
      settings.allowFileAccess = false
      settings.allowContentAccess = false
      settings.blockNetworkLoads = true
      settings.textZoom = 100
      setInitialScale(200)
      webViewClient = object : WebViewClient() {
        override fun onPageFinished(view: WebView, url: String) { loaded.complete(Unit) }
      }
    }
    // Keep the renderer attached behind the chat. Lay out the entire page before drawing
    // so WebView also paints the portion below the phone's viewport.
    root.addView(web, 0, ViewGroup.LayoutParams(WIDTH, 64))
    web.loadDataWithBaseURL("https://reply.invalid/", html, "text/html", "UTF-8", null)
    withTimeoutOrNull(20_000) {
      loaded.await()
      web.awaitDraw()
      val height = web.pageHeight()
      check(height > 64) { "无法读取问答内容" }
      check(height <= MAX_HEIGHT) { "回复过长，无法生成单张图片，请导出 HTML" }
      web.layoutParams = web.layoutParams.apply { this.height = height }
      web.awaitDraw()
    } ?: error("生成图片超时，请重试或导出 HTML")
    Bitmap.createBitmap(WIDTH, web.height, Bitmap.Config.ARGB_8888).also {
      it.eraseColor(Color.WHITE)
      web.draw(Canvas(it))
    }
  } finally {
    root.removeView(web)
    web.destroy()
  }
}
