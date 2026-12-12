package app.agentboard2.images

import android.util.Base64
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.util.UUID
import java.util.concurrent.CompletableFuture
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread

class WorkspaceVideoModule : Module() {
  private val streams = ConcurrentHashMap<String, Stream>()

  override fun definition() = ModuleDefinition {
    Name("AgentBoardWorkspaceVideo")
    Events("read")
    AsyncFunction("open") { id: String, size: Double, mime: String ->
      require(size > 0 && mime in listOf("video/mp4", "video/webm", "video/quicktime"))
      val stream = Stream(id, size.toLong(), mime)
      streams.put(id, stream)?.close()
      stream.start()
    }
    Function("reply") { id: String, request: String, data: String ->
      streams[id]?.pending?.get(request)?.complete(data)
      Unit
    }
    Function("close") { id: String -> streams.remove(id)?.close(); Unit }
    OnDestroy {
      streams.values.forEach { it.close() }
      streams.clear()
    }
  }

  private inner class Stream(val id: String, val size: Long, val mime: String) {
    private val server = ServerSocket(0, 8, InetAddress.getByName("127.0.0.1"))
    private val path = "/" + UUID.randomUUID()
    private val clients = ConcurrentHashMap.newKeySet<Socket>()
    val pending = ConcurrentHashMap<String, CompletableFuture<String>>()

    fun start(): String {
      thread(name = "video-listener", isDaemon = true) {
        while (!server.isClosed) {
          val socket = runCatching { server.accept() }.getOrNull() ?: break
          clients.add(socket)
          if (server.isClosed || clients.size > 8) {
            clients.remove(socket)
            socket.close()
            continue
          }
          thread(name = "video-range", isDaemon = true) {
            try { socket.use { serve(it) } }
            catch (_: Exception) { /* Seek, disconnect or read timeout. */ }
            finally { clients.remove(socket) }
          }
        }
      }
      return "http://127.0.0.1:" + server.localPort + path
    }

    fun close() {
      server.close()
      clients.forEach { runCatching { it.close() } }
      pending.values.forEach { it.cancel(false) }
    }

    private fun serve(socket: Socket) {
      socket.soTimeout = 10000
      val input = socket.getInputStream().buffered()
      val header = StringBuilder()
      while (!header.endsWith("\r\n\r\n")) {
        val byte = input.read()
        if (byte < 0 || header.length >= 8192) return
        header.append(byte.toChar())
      }
      val lines = header.toString().split("\r\n")
      val request = lines.first().split(" ")
      if (request.size != 3 || request[1] != path || request[0] !in listOf("HEAD", "GET")) return
      val output = socket.getOutputStream()
      val range = lines.firstOrNull { it.startsWith("Range:", true) }?.substringAfter(':')?.trim()
      var start = 0L
      var end = size - 1
      if (range != null) {
        val match = Regex("bytes=([0-9]*)-([0-9]*)", RegexOption.IGNORE_CASE).matchEntire(range)
        val from = match?.groupValues?.get(1)?.toLongOrNull()
        val to = match?.groupValues?.get(2)?.toLongOrNull()
        start = from ?: (size - (to ?: 0)).coerceAtLeast(0)
        if (from != null && to != null) end = minOf(end, to)
        if (start > end) {
          output.write(("HTTP/1.1 416 Range Not Satisfiable\r\nContent-Range: bytes */" + size + "\r\nContent-Length: 0\r\n\r\n").toByteArray())
          return
        }
      }
      val status = if (range == null) "200 OK" else "206 Partial Content"
      val response = buildString {
        append("HTTP/1.1 " + status + "\r\nContent-Type: " + mime + "\r\n")
        append("Connection: close\r\nAccept-Ranges: bytes\r\nCache-Control: no-store\r\n")
        if (range != null) append("Content-Range: bytes " + start + "-" + end + "/" + size + "\r\n")
        append("Content-Length: " + (end - start + 1) + "\r\n\r\n")
      }
      output.write(response.toByteArray())
      if (request[0] == "HEAD") return
      var offset = start
      while (offset <= end && !server.isClosed) {
        val token = UUID.randomUUID().toString()
        val result = CompletableFuture<String>()
        pending[token] = result
        val bytes = try {
          if (server.isClosed) return
          sendEvent("read", mapOf("id" to id, "request" to token, "offset" to offset.toDouble()))
          Base64.decode(result.get(45, TimeUnit.SECONDS), Base64.DEFAULT)
        } finally { pending.remove(token) }
        if (bytes.isEmpty() || offset + bytes.size > size) return
        output.write(bytes, 0, minOf(bytes.size.toLong(), end - offset + 1).toInt())
        offset += bytes.size
      }
    }
  }
}
