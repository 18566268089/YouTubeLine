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
            else -> null // follow system default proxy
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
                    val loc = conn.getHeaderField("Location") ?: return code to ByteArray(0)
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
 * Proxy-aware Media3 DataSource supporting Range seeks and YouTube CDN redirects.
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

    private var currentUri: Uri? = null
    private var conn: HttpURLConnection? = null
    private var input: InputStream? = null
    private var bytesRemaining: Long = C.LENGTH_UNSET.toLong()
    private var opened = false

    override fun open(dataSpec: DataSpec): Long {
        currentUri = dataSpec.uri
        transferInitializing(dataSpec)
        var target = dataSpec.uri.toString()
        var responseConn: HttpURLConnection? = null

        for (hop in 0 until 6) {
            val headers = LinkedHashMap<String, String>()
            headers["User-Agent"] = userAgent
            headers["Accept-Encoding"] = "identity"
            headers.putAll(extraHeaders)
            if (dataSpec.position > 0 || dataSpec.length != C.LENGTH_UNSET.toLong()) {
                val rangeEnd = if (dataSpec.length != C.LENGTH_UNSET.toLong()) {
                    (dataSpec.position + dataSpec.length - 1).toString()
                } else ""
                headers["Range"] = "bytes=${dataSpec.position}-$rangeEnd"
            }
            val c = ProxyConfig.openConnection(target, "GET", headers, 15000, 25000)
            val code = c.responseCode
            if (code in 301..303 || code == 307 || code == 308) {
                val loc = c.getHeaderField("Location")
                c.disconnect()
                if (loc.isNullOrBlank()) throw IOException("Empty redirect")
                target = URL(URL(target), loc).toString()
                continue
            }
            if (code !in 200..299) {
                c.disconnect()
                throw IOException("HTTP $code")
            }
            responseConn = c
            break
        }

        val c = responseConn ?: throw IOException("Too many redirects")
        conn = c
        input = c.inputStream
        opened = true
        val contentLen = c.contentLengthLong
        bytesRemaining = when {
            dataSpec.length != C.LENGTH_UNSET.toLong() -> dataSpec.length
            contentLen >= 0 -> contentLen
            else -> C.LENGTH_UNSET.toLong()
        }
        transferStarted(dataSpec)
        return bytesRemaining
    }

    override fun read(buffer: ByteArray, offset: Int, length: Int): Int {
        if (length == 0) return 0
        if (bytesRemaining == 0L) return C.RESULT_END_OF_INPUT
        val toRead = if (bytesRemaining == C.LENGTH_UNSET.toLong()) length
        else minOf(length.toLong(), bytesRemaining).toInt()
        val read = input?.read(buffer, offset, toRead) ?: C.RESULT_END_OF_INPUT
        if (read == -1) return C.RESULT_END_OF_INPUT
        if (bytesRemaining != C.LENGTH_UNSET.toLong()) bytesRemaining -= read
        bytesTransferred(read)
        return read
    }

    override fun getUri(): Uri? = currentUri

    override fun close() {
        try { input?.close() } catch (_: Exception) {}
        try { conn?.disconnect() } catch (_: Exception) {}
        input = null
        conn = null
        if (opened) {
            opened = false
            transferEnded()
        }
    }
}
