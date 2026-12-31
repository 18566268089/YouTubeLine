package app.myut.mobile

import android.net.Uri
import androidx.media3.common.C
import androidx.media3.datasource.BaseDataSource
import androidx.media3.datasource.DataSource
import androidx.media3.datasource.DataSpec
import java.io.IOException
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.InetSocketAddress
import java.net.Proxy
import java.net.URL
import java.util.concurrent.atomic.AtomicReference

internal data class ProxySpec(
    val mode: String = "system", // "system" | "manual" | "direct"
    val type: String = "http",   // "http" | "socks5"
    val host: String = "127.0.0.1",
    val port: Int = 7890
)

internal object ProxyConfig {
    private val current = AtomicReference(ProxySpec())

    fun update(mode: String, type: String, host: String, port: Int) {
        val cleanMode = if (mode in setOf("system", "manual", "direct")) mode else "system"
        val cleanType = if (type == "socks5") "socks5" else "http"
        val cleanHost = host.trim().ifBlank { "127.0.0.1" }
        val cleanPort = port.coerceIn(1, 65535)
        current.set(ProxySpec(cleanMode, cleanType, cleanHost, cleanPort))
    }

    fun spec(): ProxySpec = current.get()

    fun javaProxy(): Proxy? {
        val s = current.get()
        return when (s.mode) {
            "direct" -> Proxy.NO_PROXY
            "manual" -> {
                val pType = if (s.type == "socks5") Proxy.Type.SOCKS else Proxy.Type.HTTP
                Proxy(pType, InetSocketAddress.createUnresolved(s.host, s.port))
            }
            else -> null
        }
    }

    fun openConnection(
        urlStr: String,
        method: String = "GET",
        headers: Map<String, String> = emptyMap(),
        connectTimeoutMs: Int = 15000,
        readTimeoutMs: Int = 20000
    ): HttpURLConnection {
        val url = URL(urlStr)
        val proxy = javaProxy()
        val conn = (if (proxy != null) url.openConnection(proxy) else url.openConnection()) as HttpURLConnection
        conn.requestMethod = method
        conn.connectTimeout = connectTimeoutMs
        conn.readTimeout = readTimeoutMs
        conn.instanceFollowRedirects = false
        for ((k, v) in headers) conn.setRequestProperty(k, v)
        return conn
    }

    fun fetchBytes(
        urlStr: String,
        method: String = "GET",
        headers: Map<String, String> = emptyMap(),
        body: ByteArray? = null,
        readTimeoutMs: Int = 22000
    ): Pair<Int, ByteArray> {
        var target = urlStr
        repeat(5) {
            val conn = openConnection(target, method, headers, 15000, readTimeoutMs)
            try {
                if (body != null && method == "POST") {
                    conn.doOutput = true
                    conn.setFixedLengthStreamingMode(body.size)
                    conn.outputStream.use { it.write(body) }
                }
                val code = conn.responseCode
                if (code in 301..303 || code == 307 || code == 308) {
                    val loc = conn.getHeaderField("Location")
                    conn.disconnect()
                    if (loc.isNullOrBlank()) return code to ByteArray(0)
                    target = URL(URL(target), loc).toString()
                    return@repeat
                }
                val stream = if (code in 200..299) conn.inputStream else conn.errorStream
                val bytes = stream?.use { it.readBytes() } ?: ByteArray(0)
                if (code !in 200..299) conn.disconnect()
                return code to bytes
            } catch (e: Exception) {
                conn.disconnect()
                throw e
            }
        }
        throw IOException("Too many redirects")
    }
}

/**
 * Proxy-aware Media3 DataSource that chunks googlevideo.com requests into bounded 2 MB HTTP Ranges.
 * YouTube's googlevideo CDN rejects unbounded requests (no Range or bytes=0-) with HTTP 403/416
 * on ANDROID_VR/IOS streams, while bounded 2 MB Range requests reliably return HTTP 206.
 */
internal class ProxyHttpDataSource(
    private val userAgent: String,
    private val extraHeaders: Map<String, String> = emptyMap()
) : BaseDataSource(true) {

    class Factory(
        private val userAgent: String,
        private val extraHeaders: Map<String, String> = emptyMap()
    ) : DataSource.Factory {
        override fun createDataSource(): DataSource = ProxyHttpDataSource(userAgent, extraHeaders)
    }

    companion object {
        private const val VIDEO_CHUNK_SIZE = 1024L * 1024L       // 1 MB for googlevideo video
        private const val AUDIO_CHUNK_SIZE = 512L * 1024L        // 512 KB for googlevideo audio (YouTube 403s >=2MB audio ranges)
        private const val MIN_CHUNK_SIZE = 256L * 1024L
        private val CONTENT_RANGE_RE = Regex("""bytes\s+(\d+)-(\d+)/(\d+|\*)""", RegexOption.IGNORE_CASE)
    }

    private var currentUri: Uri? = null
    private var resolvedUrl: String = ""
    private var chunkedMode: Boolean = false
    private var activeChunkSize: Long = VIDEO_CHUNK_SIZE
    private var conn: HttpURLConnection? = null
    private var input: InputStream? = null
    private var nextPos: Long = 0L
    private var totalEndExclusive: Long = C.LENGTH_UNSET.toLong()
    private var totalRemaining: Long = C.LENGTH_UNSET.toLong()
    private var chunkRemaining: Long = C.LENGTH_UNSET.toLong()
    private var opened = false

    private fun openChunk(start: Long, requestedLength: Long): HttpURLConnection {
        var chunkSize = activeChunkSize
        var lastCode = 0
        for (attempt in 0 until 2) {
            var target = resolvedUrl
            val rangeEnd = when {
                requestedLength != C.LENGTH_UNSET.toLong() && !chunkedMode -> start + requestedLength - 1
                chunkedMode -> {
                    val maxEnd = if (totalEndExclusive != C.LENGTH_UNSET.toLong()) totalEndExclusive - 1 else Long.MAX_VALUE
                    val desiredEnd = start + chunkSize - 1
                    minOf(desiredEnd, maxEnd)
                }
                else -> -1L
            }

            var redirected = false
            for (hop in 0 until 6) {
                val headers = LinkedHashMap<String, String>()
                headers["User-Agent"] = userAgent
                headers["Accept-Encoding"] = "identity"
                headers.putAll(extraHeaders)
                if (rangeEnd >= start) {
                    headers["Range"] = "bytes=$start-$rangeEnd"
                } else if (start > 0) {
                    headers["Range"] = "bytes=$start-"
                }
                val c = ProxyConfig.openConnection(target, "GET", headers, 15000, 25000)
                val code = c.responseCode
                if (code in 301..303 || code == 307 || code == 308) {
                    val loc = c.getHeaderField("Location")
                    c.disconnect()
                    if (loc.isNullOrBlank()) throw IOException("Empty redirect")
                    target = URL(URL(target), loc).toString()
                    resolvedUrl = target
                    continue
                }
                if (code in 200..299) {
                    activeChunkSize = chunkSize
                    return c
                }
                c.disconnect()
                lastCode = code
                if (chunkedMode && code == 403 && chunkSize > MIN_CHUNK_SIZE) {
                    chunkSize = maxOf(MIN_CHUNK_SIZE, chunkSize / 2)
                    redirected = true
                    break
                }
                throw IOException("HTTP $code")
            }
            if (!redirected) break
        }
        throw IOException("HTTP $lastCode")
    }

    private fun closeCurrentStream(forceDisconnect: Boolean = false) {
        try { input?.close() } catch (_: Exception) {}
        if (forceDisconnect) {
            try { conn?.disconnect() } catch (_: Exception) {}
        }
        input = null
        conn = null
    }

    override fun open(dataSpec: DataSpec): Long {
        currentUri = dataSpec.uri
        resolvedUrl = dataSpec.uri.toString()
        val host = dataSpec.uri.host?.lowercase() ?: ""
        chunkedMode = host.endsWith("googlevideo.com")
        val lowerUrl = resolvedUrl.lowercase()
        activeChunkSize = if (lowerUrl.contains("mime=audio") || lowerUrl.contains("mime%3daudio")) {
            AUDIO_CHUNK_SIZE
        } else {
            VIDEO_CHUNK_SIZE
        }
        nextPos = dataSpec.position
        totalEndExclusive = if (dataSpec.length != C.LENGTH_UNSET.toLong()) {
            dataSpec.position + dataSpec.length
        } else C.LENGTH_UNSET.toLong()

        transferInitializing(dataSpec)
        val c = openChunk(nextPos, dataSpec.length)
        conn = c
        input = c.inputStream
        opened = true

        val contentRange = c.getHeaderField("Content-Range")
        val parsedTotal = contentRange?.let { CONTENT_RANGE_RE.find(it)?.groupValues?.get(3)?.toLongOrNull() }
        val chunkLen = c.contentLengthLong
        chunkRemaining = if (chunkLen >= 0) chunkLen else C.LENGTH_UNSET.toLong()

        if (parsedTotal != null && parsedTotal > 0) {
            val endExcl = if (totalEndExclusive != C.LENGTH_UNSET.toLong()) minOf(totalEndExclusive, parsedTotal) else parsedTotal
            totalEndExclusive = endExcl
            totalRemaining = (endExcl - nextPos).coerceAtLeast(0L)
        } else if (dataSpec.length != C.LENGTH_UNSET.toLong()) {
            totalRemaining = dataSpec.length
        } else if (!chunkedMode && chunkLen >= 0) {
            totalRemaining = chunkLen
        } else {
            totalRemaining = C.LENGTH_UNSET.toLong()
        }

        transferStarted(dataSpec)
        return totalRemaining
    }

    override fun read(buffer: ByteArray, offset: Int, length: Int): Int {
        if (length == 0) return 0
        if (totalRemaining == 0L) return C.RESULT_END_OF_INPUT

        while (true) {
            if (chunkedMode && chunkRemaining == 0L) {
                closeCurrentStream(false)
                if (totalRemaining == 0L) return C.RESULT_END_OF_INPUT
                if (totalEndExclusive != C.LENGTH_UNSET.toLong() && nextPos >= totalEndExclusive) {
                    totalRemaining = 0L
                    return C.RESULT_END_OF_INPUT
                }
                val c = openChunk(nextPos, C.LENGTH_UNSET.toLong())
                conn = c
                input = c.inputStream
                val cl = c.contentLengthLong
                chunkRemaining = if (cl >= 0) cl else C.LENGTH_UNSET.toLong()
                if (chunkRemaining == 0L) return C.RESULT_END_OF_INPUT
            }

            var toRead = length
            if (totalRemaining != C.LENGTH_UNSET.toLong()) toRead = minOf(toRead.toLong(), totalRemaining).toInt()
            if (chunkRemaining != C.LENGTH_UNSET.toLong()) toRead = minOf(toRead.toLong(), chunkRemaining).toInt()
            if (toRead <= 0) {
                if (chunkedMode) { chunkRemaining = 0L; continue }
                return C.RESULT_END_OF_INPUT
            }

            val n = input?.read(buffer, offset, toRead) ?: -1
            if (n == -1) {
                if (chunkedMode && (totalRemaining == C.LENGTH_UNSET.toLong() || totalRemaining > 0L)) {
                    chunkRemaining = 0L
                    continue
                }
                return C.RESULT_END_OF_INPUT
            }
            nextPos += n
            if (chunkRemaining != C.LENGTH_UNSET.toLong()) chunkRemaining -= n
            if (totalRemaining != C.LENGTH_UNSET.toLong()) totalRemaining -= n
            bytesTransferred(n)
            return n
        }
    }

    override fun getUri(): Uri? = currentUri

    override fun close() {
        closeCurrentStream(true)
        if (opened) {
            opened = false
            transferEnded()
        }
    }
}
