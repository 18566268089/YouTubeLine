package app.myut.mobile

import org.json.JSONArray
import org.json.JSONObject
import java.net.URI
import java.net.URLEncoder
import java.util.concurrent.Callable
import java.util.concurrent.Executors

internal data class StreamVariant(
    val label: String,
    val height: Int,
    val videoUrl: String,
    val audioUrl: String,
    val isHls: Boolean = false,
    val isAudioOnly: Boolean = false,
    val mimeType: String = "video/mp4",
    val userAgent: String = YouTubeApi.IOS_UA
)

internal data class ResolvedPlayback(
    val videoId: String,
    val title: String,
    val author: String,
    val durationSec: Int,
    val isLive: Boolean,
    val engine: String,
    val variants: List<StreamVariant>,
    val audioStream: StreamVariant?,
    val subtitles: JSONArray
)

internal object YouTubeApi {
    const val WEB_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
    const val IOS_UA = "com.google.ios.youtube/20.10.4 (iPhone16,2; U; CPU iOS 18_3_2 like Mac OS X;)"
    const val ANDROID_VR_UA = "com.google.android.apps.youtube.vr.oculus/1.65.10 (Linux; U; Android 12L; eureka-user Build/SQ3A.220605.009.A1) gzip"
    private const val INNERTUBE = "https://www.youtube.com/youtubei/v1"

    private val VIDEO_ID_RE = Regex("^[A-Za-z0-9_-]{11}$")
    private val CHANNEL_ID_RE = Regex("^UC[A-Za-z0-9_-]{20,30}$")
    private val rssPool = Executors.newFixedThreadPool(4)
    private val playerCache = java.util.concurrent.ConcurrentHashMap<String, Pair<Long, JSONObject>>()
    @Volatile private var cachedVisitorData: String = ""
    @Volatile private var visitorFetchedAt: Long = 0L

    fun warmup() {
        runCatching { ensureVisitorData(false) }
    }

    private fun ensureVisitorData(forceRefresh: Boolean = false): String {
        val now = System.currentTimeMillis()
        if (!forceRefresh && cachedVisitorData.isNotBlank() && now - visitorFetchedAt < 30 * 60 * 1000L) {
            return cachedVisitorData
        }
        val body = JSONObject().put(
            "context",
            JSONObject().put(
                "client",
                JSONObject()
                    .put("clientName", "ANDROID_VR")
                    .put("clientVersion", "1.65.10")
                    .put("hl", "zh-CN")
                    .put("gl", "US")
            )
        )
        val res = runCatching {
            val (code, bytes) = ProxyConfig.fetchBytes(
                "$INNERTUBE/visitor_id?prettyPrint=false",
                method = "POST",
                headers = mapOf("Content-Type" to "application/json", "User-Agent" to ANDROID_VR_UA),
                body = body.toString().toByteArray(Charsets.UTF_8),
                readTimeoutMs = 12000
            )
            if (code in 200..299) JSONObject(String(bytes, Charsets.UTF_8)) else null
        }.getOrNull()
        val vd = res?.optJSONObject("responseContext")?.optString("visitorData", "") ?: ""
        if (vd.isNotBlank()) {
            cachedVisitorData = vd
            visitorFetchedAt = now
        }
        return cachedVisitorData
    }

    private fun webContext(): JSONObject = JSONObject().put(
        "client",
        JSONObject()
            .put("clientName", "WEB")
            .put("clientVersion", "2.20250401.00.00")
            .put("hl", "zh-CN")
            .put("gl", "US")
            .put("utcOffsetMinutes", 480)
    )

    private fun iosContext(vd: String): JSONObject {
        val c = JSONObject()
            .put("clientName", "IOS")
            .put("clientVersion", "20.10.4")
            .put("deviceMake", "Apple")
            .put("deviceModel", "iPhone16,2")
            .put("osName", "iPhone")
            .put("osVersion", "18.3.2.22D82")
            .put("hl", "zh-CN")
            .put("gl", "US")
        if (vd.isNotBlank()) c.put("visitorData", vd)
        return JSONObject().put("client", c)
    }

    private fun vrContext(vd: String): JSONObject {
        val c = JSONObject()
            .put("clientName", "ANDROID_VR")
            .put("clientVersion", "1.65.10")
            .put("deviceMake", "Oculus")
            .put("deviceModel", "Quest 3")
            .put("androidSdkVersion", 32)
            .put("osName", "Android")
            .put("osVersion", "12L")
            .put("hl", "zh-CN")
            .put("gl", "US")
        if (vd.isNotBlank()) c.put("visitorData", vd)
        return JSONObject().put("client", c)
    }

    private fun postInnerTube(
        endpoint: String,
        payload: JSONObject,
        ua: String = WEB_UA,
        clientNameHeader: String = "1",
        clientVersionHeader: String = "2.20250401.00.00",
        visitorData: String = ""
    ): JSONObject {
        val headers = LinkedHashMap<String, String>()
        headers["Content-Type"] = "application/json"
        headers["User-Agent"] = ua
        headers["X-YouTube-Client-Name"] = clientNameHeader
        headers["X-YouTube-Client-Version"] = clientVersionHeader
        headers["Accept-Language"] = "zh-CN,zh;q=0.9,en;q=0.8"
        if (clientNameHeader == "1") {
            headers["Origin"] = "https://www.youtube.com"
            headers["Referer"] = "https://www.youtube.com/"
        }
        if (visitorData.isNotBlank()) {
            headers["X-Goog-Visitor-Id"] = visitorData
        }
        val (code, bytes) = ProxyConfig.fetchBytes(
            "$INNERTUBE/$endpoint?prettyPrint=false",
            method = "POST",
            headers = headers,
            body = payload.toString().toByteArray(Charsets.UTF_8)
        )
        if (code !in 200..299) {
            return JSONObject().put("error", "HTTP $code")
        }
        return runCatching { JSONObject(String(bytes, Charsets.UTF_8)) }
            .getOrElse { JSONObject().put("error", "parse_error") }
    }

    fun handleFeed(args: JSONObject): JSONObject {
        return when (args.optString("kind")) {
            "home" -> fetchHome(args.optString("category", "home"), args.optString("continuation", ""))
            "search" -> fetchSearch(
                args.optString("q", ""),
                args.optString("upload", ""),
                args.optString("duration", ""),
                args.optString("sort", "relevance"),
                args.optString("continuation", "")
            )
            "suggest" -> fetchSuggest(args.optString("q", ""))
            "channel" -> fetchChannel(args.optString("channelId", ""), args.optString("handle", ""), args.optString("continuation", ""))
            "detail" -> fetchDetail(args.optString("videoId", ""))
            "comments" -> fetchComments(args.optString("continuation", ""))
            "rss" -> fetchRss(args.optString("channelIds", ""))
            "subtitle" -> fetchSubtitle(args.optString("url", ""), args.optString("tlang", ""))
            else -> JSONObject().put("error", "unsupported_kind")
        }
    }

    private fun fetchHome(category: String, continuation: String): JSONObject {
        val body = JSONObject().put("context", webContext())
        if (continuation.isNotBlank()) {
            body.put("continuation", continuation)
            if (category == "home" || category == "trending" || category == "tech") {
                return postInnerTube("search", body)
            }
            return postInnerTube("browse", body)
        }
        when (category) {
            "home" -> {
                // Unauthenticated FEwhat_to_watch returns empty; go straight to popular weekly feed to halve cold-start latency.
                body.put("query", "popular")
                body.put("params", "EgIIAw==")
                return postInnerTube("search", body)
            }
            "trending" -> {
                body.put("query", "trending")
                body.put("params", "EgIIAg==")
                return postInnerTube("search", body)
            }
            "music" -> body.put("browseId", "UC-9-kyTW8ZkZNDHQJ6FgpwQ")
            "gaming" -> body.put("browseId", "UCOpNcN46UbXVtpKMrmU4Abg")
            "movies" -> body.put("browseId", "UClgRkhTL3_hImCAmdLfDE4g")
            "news" -> body.put("browseId", "UCYfdidRxbB8Qhf0Nx7ioOYw")
            "tech" -> {
                body.put("query", "technology review 4K")
                body.put("params", "EgIIAw==")
                return postInnerTube("search", body)
            }
            else -> body.put("browseId", "UC-9-kyTW8ZkZNDHQJ6FgpwQ")
        }
        return postInnerTube("browse", body)
    }

    private fun searchFilterParam(upload: String, duration: String, sort: String): String {
        if (sort == "date" && upload.isBlank() && duration.isBlank()) return "CAI="
        if (sort == "views" && upload.isBlank() && duration.isBlank()) return "CAM="
        return when {
            upload == "today" -> "EgIIAg=="
            upload == "week" -> "EgIIAw=="
            upload == "month" -> "EgIIBA=="
            upload == "year" -> "EgIIBQ=="
            duration == "short" -> "EgIYAQ=="
            duration == "medium" -> "EgIYAw=="
            duration == "long" -> "EgIYAg=="
            else -> ""
        }
    }

    private fun fetchSearch(q: String, upload: String, duration: String, sort: String, continuation: String): JSONObject {
        val body = JSONObject().put("context", webContext())
        if (continuation.isNotBlank()) {
            body.put("continuation", continuation)
        } else {
            body.put("query", q)
            val sp = searchFilterParam(upload, duration, sort)
            if (sp.isNotBlank()) body.put("params", sp)
        }
        return postInnerTube("search", body)
    }

    private fun fetchSuggest(q: String): JSONObject {
        if (q.isBlank()) return JSONObject().put("data", JSONArray())
        val enc = URLEncoder.encode(q, "UTF-8")
        val url = "https://suggestqueries.google.com/complete/search?client=firefox&ds=yt&hl=zh-CN&q=$enc"
        val (code, bytes) = ProxyConfig.fetchBytes(url, headers = mapOf("User-Agent" to WEB_UA))
        if (code !in 200..299) return JSONObject().put("data", JSONArray())
        val arr = runCatching { JSONArray(String(bytes, Charsets.UTF_8)) }.getOrDefault(JSONArray())
        return JSONObject().put("data", arr)
    }

    private fun fetchChannel(channelId: String, handle: String, continuation: String): JSONObject {
        val body = JSONObject().put("context", webContext())
        if (continuation.isNotBlank()) {
            body.put("continuation", continuation)
            return postInnerTube("browse", body)
        }
        var targetId = channelId.trim()
        if (!CHANNEL_ID_RE.matches(targetId) && handle.isNotBlank()) {
            val cleanHandle = if (handle.startsWith("/")) handle else "/$handle"
            val resolvePayload = JSONObject()
                .put("context", webContext())
                .put("url", "https://www.youtube.com$cleanHandle")
            val resolved = postInnerTube("navigation/resolve_url", resolvePayload)
            targetId = resolved.optJSONObject("endpoint")?.optJSONObject("browseEndpoint")?.optString("browseId", "") ?: ""
        }
        if (!CHANNEL_ID_RE.matches(targetId)) return JSONObject().put("error", "无效的频道标识")
        body.put("browseId", targetId)
        body.put("params", "EgZ2aWRlb3PyBgQKAjoA") // Videos tab
        return postInnerTube("browse", body)
    }

    private fun fetchDetail(videoId: String): JSONObject {
        if (!VIDEO_ID_RE.matches(videoId)) return JSONObject().put("error", "invalid_video_id")
        val nextBody = JSONObject().put("context", webContext()).put("videoId", videoId)
        val nextRes = postInnerTube("next", nextBody)
        val cached = playerCache[videoId]?.takeIf { System.currentTimeMillis() - it.first < 60_000L }?.second
        return JSONObject().put("next", nextRes).put("player", cached ?: JSONObject.NULL)
    }

    private fun fetchComments(continuation: String): JSONObject {
        if (continuation.isBlank()) return JSONObject().put("error", "empty_continuation")
        val body = JSONObject().put("context", webContext()).put("continuation", continuation)
        return postInnerTube("next", body)
    }

    private fun fetchRss(channelIdsCsv: String): JSONObject {
        val ids = channelIdsCsv.split(',').map { it.trim() }.filter { CHANNEL_ID_RE.matches(it) }.distinct().take(20)
        val tasks = ids.map { id ->
            Callable {
                val url = "https://www.youtube.com/feeds/videos.xml?channel_id=$id"
                val xml = runCatching {
                    val (code, bytes) = ProxyConfig.fetchBytes(url, headers = mapOf("User-Agent" to WEB_UA), readTimeoutMs = 12000)
                    if (code in 200..299) String(bytes, Charsets.UTF_8) else ""
                }.getOrDefault("")
                JSONObject().put("channelId", id).put("xml", xml)
            }
        }
        val arr = JSONArray()
        for (f in rssPool.invokeAll(tasks)) {
            runCatching { arr.put(f.get()) }
        }
        return JSONObject().put("feeds", arr)
    }

    private fun fetchSubtitle(baseUrl: String, tlang: String): JSONObject {
        val uri = runCatching { URI(baseUrl) }.getOrNull() ?: return JSONObject().put("error", "invalid_url")
        val host = uri.host?.lowercase() ?: ""
        if (uri.scheme != "https" || (!host.endsWith(".youtube.com") && host != "youtube.com")) {
            return JSONObject().put("error", "blocked_subtitle_host")
        }
        var url = if (baseUrl.contains("fmt=")) baseUrl.replace(Regex("fmt=[^&]+"), "fmt=json3")
        else "$baseUrl&fmt=json3"
        if (tlang.isNotBlank() && Regex("^[A-Za-z-]{2,12}$").matches(tlang)) {
            url += "&tlang=$tlang"
        }
        val (code, bytes) = ProxyConfig.fetchBytes(url, headers = mapOf("User-Agent" to WEB_UA))
        if (code !in 200..299) return JSONObject().put("error", "HTTP $code")
        return JSONObject().put("body", String(bytes, Charsets.UTF_8))
    }

    fun proxyTest(): JSONObject {
        val start = System.currentTimeMillis()
        return try {
            val (code, _) = ProxyConfig.fetchBytes(
                "https://www.youtube.com/generate_204",
                headers = mapOf("User-Agent" to WEB_UA),
                readTimeoutMs = 10000
            )
            val latency = System.currentTimeMillis() - start
            if (code in 200..399) {
                JSONObject().put("ok", true).put("latencyMs", latency).put("status", code)
            } else {
                JSONObject().put("ok", false).put("error", "HTTP $code").put("latencyMs", latency)
            }
        } catch (e: Exception) {
            JSONObject().put("ok", false).put("error", e.message ?: "连接失败")
        }
    }

    /**
     * Multi-client L1 InnerTube ad-free stream resolver (IOS HLS + ANDROID_VR DASH/MP4).
     */
    fun resolvePlayback(videoId: String): ResolvedPlayback? {
        if (!VIDEO_ID_RE.matches(videoId)) return null

        for (round in 0..1) {
            val vd = ensureVisitorData(forceRefresh = round > 0)
            val attempts = listOf(
                Triple("ANDROID_VR", ANDROID_VR_UA, Triple("28", "1.65.10", vrContext(vd))),
                Triple("IOS", IOS_UA, Triple("5", "20.10.4", iosContext(vd)))
            )

            for ((label, ua, meta) in attempts) {
                val (clientId, clientVer, ctx) = meta
                val body = JSONObject()
                    .put("context", ctx)
                    .put("videoId", videoId)
                    .put("contentCheckOk", true)
                    .put("racyCheckOk", true)
                val res = runCatching {
                    postInnerTube("player", body, ua = ua, clientNameHeader = clientId, clientVersionHeader = clientVer, visitorData = vd)
                }.getOrNull() ?: continue
                val status = res.optJSONObject("playabilityStatus")?.optString("status", "") ?: ""
                if (status != "OK") continue
                val sd = res.optJSONObject("streamingData") ?: continue
                if (playerCache.size > 16) playerCache.clear()
                playerCache[videoId] = System.currentTimeMillis() to res

                val vdObj = res.optJSONObject("videoDetails") ?: JSONObject()
                val title = vdObj.optString("title", "")
                val author = vdObj.optString("author", "")
                val durationSec = vdObj.optString("lengthSeconds", "0").toIntOrNull() ?: 0
                val isLive = vdObj.optBoolean("isLiveContent", false)
                val subtitles = extractSubtitles(res)

                val variants = mutableListOf<StreamVariant>()

                val hls = sd.optString("hlsManifestUrl", "")
                if (hls.startsWith("https://")) {
                    variants.add(StreamVariant("自动 (HLS)", 1080, hls, "", isHls = true, userAgent = ua))
                }

                val adaptive = sd.optJSONArray("adaptiveFormats") ?: JSONArray()
                var bestAudioUrl = ""
                var bestAudioBitrate = -1
                var bestAudioMime = "audio/mp4"
                val videoCandidates = LinkedHashMap<Int, Pair<Int, Pair<String, String>>>()

                for (i in 0 until adaptive.length()) {
                    val f = adaptive.optJSONObject(i) ?: continue
                    val url = f.optString("url", "")
                    if (!url.startsWith("https://")) continue
                    val mime = f.optString("mimeType", "")
                    val bitrate = f.optInt("bitrate", 0)
                    if (mime.startsWith("audio/")) {
                        val itag = f.optInt("itag", 0)
                        if (itag == 139) continue // itag 139 frequently returns HTTP 403 on googlevideo CDN
                        val bonus = when {
                            itag == 140 -> 2_000_000
                            mime.contains("mp4a") -> 500_000
                            else -> 0
                        }
                        if (bitrate + bonus > bestAudioBitrate) {
                            bestAudioBitrate = bitrate + bonus
                            bestAudioUrl = url
                            bestAudioMime = mime.substringBefore(";")
                        }
                    } else if (mime.startsWith("video/")) {
                        val h = f.optInt("height", 0)
                        if (h <= 0) continue
                        val score = bitrate + if (mime.contains("avc1")) 5_000_000 else if (mime.contains("mp4")) 2_000_000 else 0
                        val prev = videoCandidates[h]
                        if (prev == null || score > prev.first) {
                            videoCandidates[h] = score to (url to mime.substringBefore(";"))
                        }
                    }
                }

                if (bestAudioUrl.isNotBlank()) {
                    val heights = videoCandidates.keys.sortedDescending()
                    for (h in heights) {
                        val (vUrl, vMime) = videoCandidates[h]!!.second
                        variants.add(StreamVariant("${h}p", h, vUrl, bestAudioUrl, isHls = false, mimeType = vMime, userAgent = ua))
                    }
                }

                val formats = sd.optJSONArray("formats") ?: JSONArray()
                for (i in 0 until formats.length()) {
                    val f = formats.optJSONObject(i) ?: continue
                    val url = f.optString("url", "")
                    if (!url.startsWith("https://")) continue
                    val h = f.optInt("height", 360)
                    if (variants.none { !it.isHls && it.height == h }) {
                        variants.add(StreamVariant("${h}p", h, url, "", isHls = false, mimeType = "video/mp4", userAgent = ua))
                    }
                }

                val audioOnlyVariant = if (bestAudioUrl.isNotBlank()) {
                    StreamVariant("纯音频", 0, "", bestAudioUrl, isAudioOnly = true, mimeType = bestAudioMime, userAgent = ua)
                } else null

                if (variants.isNotEmpty() || audioOnlyVariant != null) {
                    return ResolvedPlayback(
                        videoId = videoId,
                        title = title,
                        author = author,
                        durationSec = durationSec,
                        isLive = isLive,
                        engine = "InnerTube $label",
                        variants = variants,
                        audioStream = audioOnlyVariant,
                        subtitles = subtitles
                    )
                }
            }
        }
        return null
    }

    private fun extractSubtitles(playerRes: JSONObject): JSONArray {
        val out = JSONArray()
        val tracks = playerRes.optJSONObject("captions")
            ?.optJSONObject("playerCaptionsTracklistRenderer")
            ?.optJSONArray("captionTracks") ?: return out
        for (i in 0 until tracks.length()) {
            val t = tracks.optJSONObject(i) ?: continue
            val baseUrl = t.optString("baseUrl", "")
            if (!baseUrl.startsWith("https://")) continue
            val nameObj = t.optJSONObject("name")
            val name = nameObj?.optString("simpleText")?.ifBlank {
                nameObj.optJSONArray("runs")?.optJSONObject(0)?.optString("text", "") ?: ""
            } ?: t.optString("languageCode", "")
            out.put(
                JSONObject()
                    .put("lang", t.optString("languageCode", ""))
                    .put("name", name)
                    .put("baseUrl", baseUrl)
                    .put("isAuto", t.optString("kind") == "asr")
                    .put("isTranslatable", t.optBoolean("isTranslatable", false))
            )
        }
        return out
    }
}
