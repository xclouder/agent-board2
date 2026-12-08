package app.agentboard2.dictation

import android.annotation.SuppressLint
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import android.os.Handler
import android.os.Looper
import android.util.Base64
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.concurrent.thread
import kotlin.math.sqrt

internal class PcmCapture(private val emit: (String, String, Map<String, Any>) -> Unit) {
  private class Recording(val id: String, val audio: AudioRecord) {
    val running = AtomicBoolean(true)
    fun stop() {
      running.set(false)
      try { audio.stop() } catch (_: IllegalStateException) {}
    }
  }

  private val main = Handler(Looper.getMainLooper())
  private var active: Recording? = null

  @SuppressLint("MissingPermission")
  fun start(id: String): Boolean {
    cancel(notify = true)
    val minimum = AudioRecord.getMinBufferSize(RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT)
    if (minimum < 0) return false
    val input = try {
      AudioRecord(MediaRecorder.AudioSource.VOICE_RECOGNITION, RATE, AudioFormat.CHANNEL_IN_MONO,
        AudioFormat.ENCODING_PCM_16BIT, maxOf(minimum, CHUNK * 4))
    } catch (_: RuntimeException) { return false }
    if (input.state != AudioRecord.STATE_INITIALIZED) { input.release(); return false }
    try { input.startRecording() }
    catch (_: RuntimeException) { input.release(); return false }
    if (input.recordingState != AudioRecord.RECORDSTATE_RECORDING) { input.release(); return false }
    val recording = Recording(id, input)
    active = recording
    thread(name = "agentboard2-dictation") { record(recording) }
    return true
  }

  fun stop(id: String) {
    active?.takeIf { it.id == id }?.stop()
  }

  fun cancel(id: String? = null, notify: Boolean = false) {
    val recording = active ?: return
    if (id != null && id != recording.id) return
    active = null
    recording.stop()
    if (notify) emit(recording.id, "cancelled", emptyMap())
  }

  private fun record(recording: Recording) {
    val samples = ShortArray(CHUNK)
    var total = 0
    var failed = false
    try {
      while (recording.running.get() && total < LIMIT) {
        val count = recording.audio.read(samples, 0, minOf(CHUNK, LIMIT - total), AudioRecord.READ_BLOCKING)
        if (count <= 0) {
          failed = recording.running.get()
          break
        }
        val bytes = ByteBuffer.allocate(count * 2).order(ByteOrder.LITTLE_ENDIAN)
        var meanSquare = 0.0
        for (index in 0 until count) {
          val value = samples[index]
          bytes.putShort(value)
          val normalized = value / 32768.0
          meanSquare += normalized * normalized
        }
        val pcm = Base64.encodeToString(bytes.array(), Base64.NO_WRAP)
        val level = (sqrt(meanSquare / count) * 8).coerceIn(0.0, 1.0)
        main.post {
          if (active === recording) emit(recording.id, "pcm", mapOf("pcm" to pcm, "level" to level))
        }
        total += count
      }
    } catch (_: RuntimeException) {
      failed = recording.running.get()
    } finally {
      main.post {
        recording.stop()
        recording.audio.release()
        if (active === recording) {
          active = null
          emit(recording.id, if (failed) "captureError" else "captureEnded", emptyMap())
        }
      }
    }
  }

  private companion object {
    const val RATE = 16_000
    const val CHUNK = RATE / 4
    const val LIMIT = RATE * 180
  }
}
