package app.agentboard2.dictation

import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class AndroidDictationModule : Module() {
  private var recognizer: SpeechRecognizer? = null
  private var activeId: String? = null
  private var generation = 0
  private val main = Handler(Looper.getMainLooper())
  private val capture = PcmCapture { id, kind, data -> sendEvent("dictation", mapOf("id" to id, "kind" to kind) + data) }

  override fun definition() = ModuleDefinition {
    Name("AgentBoardAndroidDictation")
    Events("dictation")

    AsyncFunction("start") { id: String ->
      val context = appContext.reactContext ?: return@AsyncFunction false
      capture.cancel(notify = true)
      activeId?.let { finish(it, "cancelled") }
      val local = Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && SpeechRecognizer.isOnDeviceRecognitionAvailable(context)
      open(id, local) || (local && open(id, false))
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("startCapture") { id: String ->
      activeId?.let { finish(it, "cancelled") }
      capture.start(id)
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("stop") { id: String ->
      if (activeId == id) recognizer?.stopListening()
      capture.stop(id)
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("cancel") { id: String ->
      if (activeId == id) destroy()
      capture.cancel(id)
    }.runOnQueue(Queues.MAIN)

    OnActivityEntersBackground { main.post { capture.cancel(notify = true); activeId?.let { finish(it, "cancelled") } } }
    OnDestroy { main.post { capture.cancel(); destroy() } }
  }

  private fun open(id: String, local: Boolean): Boolean {
    val context = appContext.reactContext ?: return false
    if (!local && !SpeechRecognizer.isRecognitionAvailable(context)) return false
    destroy()
    return try {
      val service = if (local && Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
        SpeechRecognizer.createOnDeviceSpeechRecognizer(context)
      } else SpeechRecognizer.createSpeechRecognizer(context)
      recognizer = service
      activeId = id
      service.setRecognitionListener(listener(id, generation, local))
      service.startListening(Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
        putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
        putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
        putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1)
      })
      true
    } catch (_: RuntimeException) {
      destroy()
      false
    }
  }

  private fun emit(id: String, kind: String, data: Map<String, Any> = emptyMap()) {
    if (activeId == id) sendEvent("dictation", mapOf("id" to id, "kind" to kind) + data)
  }

  private fun destroy() {
    generation++
    activeId = null
    recognizer?.destroy()
    recognizer = null
  }

  private fun finish(id: String, kind: String, data: Map<String, Any> = emptyMap()) {
    if (activeId != id) return
    emit(id, kind, data)
    destroy()
  }

  private fun listener(id: String, attempt: Int, local: Boolean) = object : RecognitionListener {
    private fun current() = activeId == id && generation == attempt
    override fun onReadyForSpeech(params: Bundle?) { if (current()) emit(id, "ready") }
    override fun onBeginningOfSpeech() {}
    override fun onRmsChanged(rmsdB: Float) {
      if (current() && rmsdB.isFinite()) emit(id, "meter", mapOf("level" to ((rmsdB + 2) / 12).coerceIn(0f, 1f)))
    }
    override fun onBufferReceived(buffer: ByteArray?) {}
    override fun onEndOfSpeech() { if (current()) emit(id, "finishing") }
    override fun onError(error: Int) {
      if (!current()) return
      if (local && (error == SpeechRecognizer.ERROR_LANGUAGE_NOT_SUPPORTED || error == SpeechRecognizer.ERROR_LANGUAGE_UNAVAILABLE)) {
        emit(id, "starting")
        if (open(id, false)) return
        sendEvent("dictation", mapOf("id" to id, "kind" to "error", "code" to error))
        return
      }
      finish(id, "error", mapOf("code" to error))
    }
    override fun onResults(results: Bundle?) {
      if (current()) finish(id, "result", mapOf("text" to transcript(results)))
    }
    override fun onPartialResults(partialResults: Bundle?) {
      if (current()) emit(id, "partial", mapOf("text" to transcript(partialResults)))
    }
    override fun onEvent(eventType: Int, params: Bundle?) {}

    private fun transcript(bundle: Bundle?): String =
      bundle?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull().orEmpty()
  }
}
