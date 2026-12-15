package app.agentboard2.images

import android.content.ClipData
import android.content.ClipboardManager
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import android.provider.OpenableColumns
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class AndroidImageActionsModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("AgentBoardAndroidImageActions")

    AsyncFunction("clipboardFiles") {
      val context = appContext.reactContext ?: error("Android context is unavailable")
      val clip = context.getSystemService(ClipboardManager::class.java)?.primaryClip
      val resolver = context.contentResolver
      if (clip == null) emptyList() else (0 until clip.itemCount).mapNotNull { index ->
        val uri = clip.getItemAt(index).uri?.takeIf { it.scheme == "content" } ?: return@mapNotNull null
        val type = resolver.getType(uri).orEmpty()
        val name = runCatching {
          resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use {
            if (it.moveToFirst()) it.getString(0) else null
          }
        }.getOrNull()
        mapOf("uri" to uri.toString(), "type" to type, "name" to (name ?: "clipboard.${imageExtensions[type] ?: "txt"}"))
      }
    }

    AsyncFunction("copy") { source: String, mime: String, name: String ->
      val activity = appContext.currentActivity ?: error("Android activity is unavailable")
      val uri = imageUri(activity, source, mime, "copy")
      val clipboard = activity.getSystemService(ClipboardManager::class.java) ?: error("Clipboard is unavailable")
      clipboard.setPrimaryClip(ClipData.newUri(activity.contentResolver, name, uri))
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("share") { source: String, mime: String ->
      val activity = appContext.currentActivity ?: error("Android activity is unavailable")
      val uri = imageUri(activity, source, mime, "share")
      val intent = Intent(Intent.ACTION_SEND).apply {
        type = mime
        putExtra(Intent.EXTRA_STREAM, uri)
        clipData = ClipData.newRawUri(null, uri)
        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
      }
      activity.startActivity(Intent.createChooser(intent, null))
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("save") { source: String, mime: String, name: String ->
      val context = appContext.reactContext ?: error("Android context is unavailable")
      saveToGallery(context, imageUri(context, source, mime, "save"), mime, name)
    }
  }
}

private val imageExtensions = mapOf("image/jpeg" to "jpg", "image/png" to "png", "image/webp" to "webp", "image/gif" to "gif")
private val stageId = Regex("[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}")

private fun imageUri(context: Context, source: String, mime: String, operation: String): Uri {
  val uri = Uri.parse(source)
  val segments = uri.pathSegments
  require(uri.scheme == "content" && uri.authority == "${context.packageName}.FileSystemFileProvider" &&
    uri.query == null && uri.fragment == null && segments.size == 4 &&
    segments[0] == "cached_expo_files" && segments[1] == "agentboard2-chat-images" &&
    segments[2].startsWith("$operation-") && stageId.matches(segments[2].substringAfter('-'))) { "Invalid cached image" }
  val extension = imageExtensions[mime] ?: error("Unsupported image type")
  val file = segments[3]
  require(file.endsWith(".$extension") && file.length > extension.length + 1 && !file.startsWith('.') &&
    file.toByteArray(Charsets.UTF_8).size <= 192 && file.none { it == '/' || it == '\\' || it.isISOControl() }) { "Invalid image filename" }
  return uri
}

private fun saveToGallery(context: Context, uri: Uri, mime: String, name: String) {
  check(Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) { "Saving images requires Android 10 or later" }
  val resolver = context.contentResolver
  val metadata = ContentValues().apply {
    put(MediaStore.MediaColumns.DISPLAY_NAME, name)
    put(MediaStore.MediaColumns.MIME_TYPE, mime)
    put(MediaStore.MediaColumns.RELATIVE_PATH, "${Environment.DIRECTORY_PICTURES}/AgentBoard2")
    put(MediaStore.MediaColumns.IS_PENDING, 1)
  }
  val target = resolver.insert(MediaStore.Images.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY), metadata)
    ?: error("The gallery refused the image")
  try {
    (resolver.openInputStream(uri) ?: error("The cached image is unavailable")).use { input ->
      (resolver.openOutputStream(target) ?: error("The gallery entry is not writable")).use { output ->
        input.copyTo(output)
      }
    }
    val ready = ContentValues().apply { put(MediaStore.MediaColumns.IS_PENDING, 0) }
    check(resolver.update(target, ready, null, null) == 1) { "Could not publish the gallery image" }
  } catch (error: Exception) {
    runCatching { resolver.delete(target, null, null) }
    throw error
  }
}
