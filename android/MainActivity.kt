package app.myut.mobile

import android.app.Activity
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Intent
import android.graphics.Color
import android.net.Uri
import android.os.Bundle
import android.view.ViewGroup
import android.webkit.WebChromeClient
import android.webkit.WebMessage
import android.webkit.WebMessagePort
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import org.json.JSONObject
import java.io.ByteArrayInputStream
import java.util.concurrent.Executors

class MainActivity : Activity() {
    private val origin = Uri.parse("https://myut.invalid")
    private val indexUrl = "$origin/index.html"
    private lateinit var rootLayout: FrameLayout
    private lateinit var web: WebView
    private lateinit var playback: PlaybackController
    private lateinit var downloads: DownloadManager
    private val store by lazy { StateStore(filesDir) }
    private val netPool = Executors.newFixedThreadPool(4)
    private val diskPool = Executors.newSingleThreadExecutor()
    @Volatile private var port: WebMessagePort? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.statusBarColor = Color.parseColor("#0F1014")
        window.navigationBarColor = Color.parseColor("#181A21")

        rootLayout = FrameLayout(this).apply {
            setBackgroundColor(Color.parseColor("#0F1014"))
        }
        web = WebView(this).apply {
            setBackgroundColor(Color.TRANSPARENT)
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = false
            settings.mediaPlaybackRequiresUserGesture = false
            settings.allowFileAccess = false
            settings.allowContentAccess = false
        }
        rootLayout.addView(web, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        setContentView(rootLayout)

        downloads = DownloadManager(this)
        playback = PlaybackController(this, rootLayout) { ev, data ->
            postEvent(ev, data)
        }

        web.webChromeClient = object : WebChromeClient() {}
        web.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? {
                val u = request.url
                if (u.scheme == "https" && u.host == "myut.invalid" && u.path == "/index.html") {
                    val stream = assets.open("index.html")
                    return WebResourceResponse("text/html", "UTF-8", stream)
                }
                // Proxy YouTube thumbnails through ProxyConfig so manual proxy works for images too!
                val host = u.host?.lowercase() ?: ""
                if (u.scheme == "https" && (host.endsWith(".ytimg.com") || host.endsWith(".ggpht.com") || host.endsWith(".googleusercontent.com"))) {
                    return runCatching {
                        val (code, bytes) = ProxyConfig.fetchBytes(u.toString(), headers = mapOf("User-Agent" to YouTubeApi.WEB_UA), readTimeoutMs = 12000)
                        if (code in 200..299) {
                            val mime = if (u.toString().contains(".webp")) "image/webp" else if (u.toString().contains(".png")) "image/png" else "image/jpeg"
                            WebResourceResponse(mime, null, ByteArrayInputStream(bytes))
                        } else null
                    }.getOrNull()
                }
                return super.shouldInterceptRequest(view, request)
            }

            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                val u = request.url
                if (u.toString() == indexUrl) return false
                if (u.host?.endsWith("youtube-nocookie.com") == true) return false
                runCatching { startActivity(Intent(Intent.ACTION_VIEW, u)) }
                return true
            }

            override fun onPageFinished(view: WebView, url: String) {
                if (url == indexUrl) connectPort()
            }
        }
        web.loadUrl(indexUrl)
    }

    private fun connectPort() {
        port?.close()
        val pair = web.createWebMessageChannel()
        port = pair[0]
        pair[0].setWebMessageCallback(object : WebMessagePort.WebMessageCallback() {
            override fun onMessage(channel: WebMessagePort, message: WebMessage) {
                if (port !== pair[0]) return
                val req = runCatching { JSONObject(message.data ?: return) }.getOrNull() ?: return
                val id = req.optInt("id")
                val op = req.optString("op")
                val args = req.optJSONObject("args") ?: JSONObject()

                val pool = if (op == "read" || op == "save") diskPool else netPool
                pool.execute {
                    val result = runCatching { dispatch(op, args) }
                        .getOrElse { JSONObject().put("error", it.message ?: "error") }
                    runOnUiThread {
                        if (port === pair[0] && !isDestroyed) {
                            pair[0].postMessage(WebMessage(JSONObject().put("id", id).put("result", result).toString()))
                        }
                    }
                }
            }
        })
        web.postWebMessage(WebMessage("myut-v1", arrayOf(pair[1])), origin)
    }

    private fun postEvent(event: String, data: JSONObject) {
        runOnUiThread {
            if (!isDestroyed) {
                port?.postMessage(WebMessage(JSONObject().put("event", event).put("data", data).toString()))
            }
        }
    }

    private fun dispatch(op: String, args: JSONObject): JSONObject {
        return when (op) {
            "feed" -> YouTubeApi.handleFeed(args)
            "playback" -> playback.handleCommand(args)
            "download" -> downloads.handle(args)
            "read" -> store.read()
            "save" -> store.save(args.optString("revision", "0"), args.optString("body", "{}"))
            "setProxy" -> {
                ProxyConfig.update(
                    args.optString("mode", "system"),
                    args.optString("type", "http"),
                    args.optString("host", "127.0.0.1"),
                    args.optInt("port", 7890)
                )
                JSONObject().put("ok", true)
            }
            "proxyTest" -> YouTubeApi.proxyTest()
            "update" -> AppUpdater.handle(this, args)
            "clearCovers" -> {
                runOnUiThread { web.clearCache(true) }
                JSONObject().put("ok", true)
            }
            "copyText" -> {
                val text = args.optString("text", "")
                runOnUiThread {
                    val cm = getSystemService(ClipboardManager::class.java)
                    cm?.setPrimaryClip(ClipData.newPlainText("MyUT", text))
                }
                JSONObject().put("ok", true)
            }
            "openExternal" -> {
                val url = args.optString("url", "")
                if (url.startsWith("https://")) {
                    runOnUiThread { runCatching { startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url))) } }
                }
                JSONObject().put("ok", true)
            }
            else -> JSONObject().put("error", "unknown_op")
        }
    }

    @Deprecated("Deprecated in Java")
    override fun onBackPressed() {
        postEvent("back", JSONObject())
    }

    override fun onUserLeaveHint() {
        super.onUserLeaveHint()
        playback.onUserLeaveHint()
    }

    override fun onPause() {
        super.onPause()
        playback.onPause()
    }

    override fun onDestroy() {
        port?.close()
        playback.destroy()
        netPool.shutdownNow()
        diskPool.shutdownNow()
        super.onDestroy()
    }
}
