package app.myut.mobile

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.media.MediaCodec
import android.media.MediaExtractor
import android.media.MediaMuxer
import android.os.Build
import android.os.IBinder
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.nio.ByteBuffer
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

class DownloadService : Service() {
    companion object {
        const val CHANNEL_ID = "myut_downloads"
        const val NOTIF_ID = 102

        fun start(ctx: Context, text: String) {
            val i = Intent(ctx, DownloadService::class.java).putExtra("text", text)
            runCatching {
                if (Build.VERSION.SDK_INT >= 26) ctx.startForegroundService(i)
                else ctx.startService(i)
            }
        }

        fun stop(ctx: Context) {
            runCatching { ctx.stopService(Intent(ctx, DownloadService::class.java)) }
        }
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        if (Build.VERSION.SDK_INT >= 26) {
            val nm = getSystemService(NotificationManager::class.java)
            if (nm?.getNotificationChannel(CHANNEL_ID) == null) {
                nm?.createNotificationChannel(
                    NotificationChannel(CHANNEL_ID, "离线下载", NotificationManager.IMPORTANCE_LOW)
                )
            }
        }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val text = intent?.getStringExtra("text") ?: "正在下载..."
        val n = Notification.Builder(this, CHANNEL_ID)
            .setSmallIcon(android.R.drawable.stat_sys_download)
            .setContentTitle("MyUT 离线下载")
            .setContentText(text)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .build()
        runCatching {
            if (Build.VERSION.SDK_INT >= 29) startForeground(NOTIF_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
            else startForeground(NOTIF_ID, n)
        }
        return START_NOT_STICKY
    }
}

internal data class DownloadTask(
    val id: String,
    val videoId: String,
    val title: String,
    val author: String,
    val thumb: String,
    val quality: String,
    val mode: String, // "video" | "audio"
    @Volatile var progress: Double = 0.0,
    @Volatile var message: String = "等待中",
    @Volatile var error: String = ""
)

/**
 * Pure native Android downloader:
 * - Pure audio (M4A): direct HTTP stream download
 * - Video (MP4): direct muxed MP4 OR separate Video (MP4) + Audio (M4A) muxed via Android MediaMuxer
 */
internal class DownloadManager(private val ctx: Context) {
    private val dir = File(ctx.filesDir, "downloads").apply { mkdirs() }
    private val indexFile = File(ctx.filesDir, "downloads-index.json")
    private val worker = Executors.newSingleThreadExecutor()
    private val lock = Any()
    private val waiting = ArrayDeque<DownloadTask>()
    private val failed = mutableListOf<DownloadTask>()
    @Volatile private var active: DownloadTask? = null
    private val cancelled = AtomicBoolean(false)

    private fun readIndex(): JSONObject {
        if (!indexFile.isFile) return JSONObject()
        return runCatching { JSONObject(indexFile.readText(Charsets.UTF_8)) }.getOrDefault(JSONObject())
    }

    private fun writeIndex(obj: JSONObject) {
        runCatching { indexFile.writeText(obj.toString(), Charsets.UTF_8) }
    }

    fun handle(args: JSONObject): JSONObject {
        return when (args.optString("op")) {
            "status" -> statusJson()
            "start" -> {
                val vid = args.optString("videoId", "")
                if (!Regex("^[A-Za-z0-9_-]{11}$").matches(vid)) return JSONObject().put("error", "无效视频 ID")
                val task = DownloadTask(
                    id = "${vid}_${System.currentTimeMillis()}",
                    videoId = vid,
                    title = args.optString("title", vid),
                    author = args.optString("author", ""),
                    thumb = args.optString("thumb", ""),
                    quality = args.optString("quality", "1080"),
                    mode = if (args.optString("mode") == "audio") "audio" else "video"
                )
                synchronized(lock) {
                    waiting.addLast(task)
                }
                kickNext()
                statusJson()
            }
            "cancel" -> {
                val id = args.optString("taskId", "")
                synchronized(lock) {
                    if (active?.id == id || id.isBlank()) cancelled.set(true)
                    waiting.removeAll { it.id == id }
                }
                statusJson()
            }
            "retry" -> {
                val id = args.optString("taskId", "")
                synchronized(lock) {
                    val idx = failed.indexOfFirst { it.id == id }
                    if (idx >= 0) {
                        val t = failed.removeAt(idx)
                        t.error = ""
                        t.progress = 0.0
                        t.message = "等待重试"
                        waiting.addLast(t)
                    }
                }
                kickNext()
                statusJson()
            }
            "delete" -> {
                val name = File(args.optString("file", "")).name
                val target = File(dir, name)
                if (target.isFile) target.delete()
                val idx = readIndex()
                idx.remove(name)
                writeIndex(idx)
                statusJson()
            }
            else -> statusJson()
        }
    }

    private fun kickNext() {
        synchronized(lock) {
            if (active != null || waiting.isEmpty()) return
            active = waiting.removeFirst()
            cancelled.set(false)
        }
        worker.execute { runActive() }
    }

    private fun runActive() {
        val task = active ?: return
        var lastNotifMs = 0L
        var lastNotifPct = -10
        fun notifyProgress(pct: Int) {
            val now = System.currentTimeMillis()
            if (now - lastNotifMs >= 1000L || kotlin.math.abs(pct - lastNotifPct) >= 2) {
                lastNotifMs = now
                lastNotifPct = pct
                DownloadService.start(ctx, "${task.title} ($pct%)")
            }
        }
        try {
            DownloadService.start(ctx, "解析中：${task.title}")
            task.message = "正在解析媒体流..."
            val resolved = YouTubeApi.resolvePlayback(task.videoId)
                ?: throw IllegalStateException("无法解析视频流（请检查代理）")

            val ext = if (task.mode == "audio") "m4a" else "mp4"
            val safeTitle = task.title.replace(Regex("[\\\\/:*?\"<>|\\p{Cntrl}]"), "_").trim().trim('.').take(50).ifBlank { task.videoId }
            val outName = "${safeTitle}_${task.videoId}.$ext"
            val outFile = File(dir, outName)

            if (task.mode == "audio") {
                val audio = resolved.audioStream ?: throw IllegalStateException("未找到音频流")
                task.message = "正在下载音频..."
                downloadToFile(audio.audioUrl, audio.userAgent, outFile) { p ->
                    task.progress = p
                    notifyProgress(p.toInt())
                }
            } else {
                val targetH = task.quality.replace("p", "", ignoreCase = true).toIntOrNull() ?: 1080
                val mp4Variants = resolved.variants.filter { !it.isHls && it.mimeType.contains("mp4") }
                val picked = mp4Variants.filter { it.height <= targetH }.maxByOrNull { it.height }
                    ?: mp4Variants.minByOrNull { kotlin.math.abs(it.height - targetH) }
                    ?: resolved.variants.firstOrNull { !it.isHls }
                    ?: throw IllegalStateException("未找到可下载的 MP4 格式")

                if (picked.audioUrl.isBlank()) {
                    task.message = "正在下载 ${picked.label} MP4..."
                    downloadToFile(picked.videoUrl, picked.userAgent, outFile) { p ->
                        task.progress = p
                        notifyProgress(p.toInt())
                    }
                } else {
                    val tmpV = File(dir, ".${task.videoId}.v.tmp")
                    val tmpA = File(dir, ".${task.videoId}.a.tmp")
                    try {
                        task.message = "下载视频轨 (${picked.label})..."
                        downloadToFile(picked.videoUrl, picked.userAgent, tmpV) { p ->
                            task.progress = p * 0.72
                            notifyProgress(task.progress.toInt())
                        }
                        task.message = "下载音频轨..."
                        downloadToFile(picked.audioUrl, picked.userAgent, tmpA) { p ->
                            task.progress = 72.0 + p * 0.20
                            notifyProgress(task.progress.toInt())
                        }
                        task.message = "正在封装 MP4..."
                        task.progress = 94.0
                        DownloadService.start(ctx, "正在封装 MP4：${task.title}")
                        muxVideoAndAudio(tmpV, tmpA, outFile)
                        task.progress = 100.0
                    } finally {
                        tmpV.delete()
                        tmpA.delete()
                    }
                }
            }

            val idx = readIndex()
            idx.put(
                outName,
                JSONObject()
                    .put("file", outName)
                    .put("videoId", task.videoId)
                    .put("title", resolved.title.ifBlank { task.title })
                    .put("author", resolved.author.ifBlank { task.author })
                    .put("thumb", task.thumb)
                    .put("mode", task.mode)
                    .put("savedAt", System.currentTimeMillis())
            )
            writeIndex(idx)
        } catch (e: Exception) {
            if (!cancelled.get()) {
                task.error = e.message ?: "下载失败"
                synchronized(lock) { failed.add(0, task) }
            }
        } finally {
            val stopSvc = synchronized(lock) {
                active = null
                waiting.isEmpty()
            }
            if (stopSvc) DownloadService.stop(ctx)
            kickNext()
        }
    }

    private fun downloadToFile(url: String, ua: String, dest: File, onProgress: (Double) -> Unit) {
        val part = File(dest.parentFile, dest.name + ".part")
        val chunkSize = 512L * 1024L
        val crRe = Regex("""bytes\s+(\d+)-(\d+)/(\d+)""", RegexOption.IGNORE_CASE)
        var currentUrl = url
        var pos = 0L
        var total = -1L
        val buf = ByteArray(64 * 1024)
        try {
            FileOutputStream(part).use { out ->
                while (true) {
                    if (cancelled.get()) throw IllegalStateException("已取消")
                    val end = if (total > 0) minOf(pos + chunkSize - 1, total - 1) else (pos + chunkSize - 1)
                    if (total > 0 && pos >= total) break

                    var conn = ProxyConfig.openConnection(
                        currentUrl,
                        "GET",
                        mapOf("User-Agent" to ua, "Range" to "bytes=$pos-$end"),
                        15000,
                        30000
                    )
                    for (hop in 0 until 5) {
                        val code = conn.responseCode
                        if (code in 301..303 || code == 307 || code == 308) {
                            val loc = conn.getHeaderField("Location") ?: break
                            conn.disconnect()
                            currentUrl = java.net.URL(java.net.URL(currentUrl), loc).toString()
                            conn = ProxyConfig.openConnection(
                                currentUrl,
                                "GET",
                                mapOf("User-Agent" to ua, "Range" to "bytes=$pos-$end"),
                                15000,
                                30000
                            )
                        } else break
                    }
                    try {
                        val code = conn.responseCode
                        if (code !in 200..299) throw IllegalStateException("HTTP $code")
                        val cr = conn.getHeaderField("Content-Range")
                        val parsedTotal = cr?.let { crRe.find(it)?.groupValues?.get(3)?.toLongOrNull() }
                        if (parsedTotal != null && parsedTotal > 0) total = parsedTotal
                        else if (code == 200 && conn.contentLengthLong > 0) total = conn.contentLengthLong

                        var readInChunk = 0L
                        conn.inputStream.use { input ->
                            while (true) {
                                if (cancelled.get()) throw IllegalStateException("已取消")
                                val n = input.read(buf)
                                if (n <= 0) break
                                out.write(buf, 0, n)
                                pos += n
                                readInChunk += n
                                if (total > 0) onProgress((pos * 100.0) / total)
                            }
                        }
                        if (code == 200 || readInChunk == 0L) break
                        if (total > 0 && pos >= total) break
                    } finally {
                        conn.disconnect()
                    }
                }
            }
            if (dest.exists()) dest.delete()
            check(part.renameTo(dest)) { "保存文件失败" }
        } catch (e: Exception) {
            part.delete()
            throw e
        }
    }

    private fun muxVideoAndAudio(videoFile: File, audioFile: File, outFile: File) {
        val vExt = MediaExtractor()
        val aExt = MediaExtractor()
        val muxer = MediaMuxer(outFile.absolutePath, MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4)
        try {
            vExt.setDataSource(videoFile.absolutePath)
            aExt.setDataSource(audioFile.absolutePath)
            var vTrack = -1
            for (i in 0 until vExt.trackCount) {
                if (vExt.getTrackFormat(i).getString(android.media.MediaFormat.KEY_MIME)?.startsWith("video/") == true) {
                    vTrack = i; break
                }
            }
            var aTrack = -1
            for (i in 0 until aExt.trackCount) {
                if (aExt.getTrackFormat(i).getString(android.media.MediaFormat.KEY_MIME)?.startsWith("audio/") == true) {
                    aTrack = i; break
                }
            }
            check(vTrack >= 0 && aTrack >= 0) { "音视频轨不兼容" }
            vExt.selectTrack(vTrack)
            aExt.selectTrack(aTrack)
            val outV = muxer.addTrack(vExt.getTrackFormat(vTrack))
            val outA = muxer.addTrack(aExt.getTrackFormat(aTrack))
            muxer.start()

            val buf = ByteBuffer.allocate(1024 * 1024)
            val info = MediaCodec.BufferInfo()
            fun copyTrack(ext: MediaExtractor, outTrack: Int) {
                while (true) {
                    if (cancelled.get()) throw IllegalStateException("已取消")
                    val size = ext.readSampleData(buf, 0)
                    if (size < 0) break
                    info.offset = 0
                    info.size = size
                    info.presentationTimeUs = ext.sampleTime
                    info.flags = if ((ext.sampleFlags and MediaExtractor.SAMPLE_FLAG_SYNC) != 0) MediaCodec.BUFFER_FLAG_KEY_FRAME else 0
                    muxer.writeSampleData(outTrack, buf, info)
                    ext.advance()
                }
            }
            copyTrack(vExt, outV)
            copyTrack(aExt, outA)
            muxer.stop()
        } finally {
            runCatching { muxer.release() }
            runCatching { vExt.release() }
            runCatching { aExt.release() }
        }
    }

    private fun formatSize(bytes: Long): String {
        val mb = bytes / (1024.0 * 1024.0)
        return if (mb >= 1024.0) String.format("%.2f GB", mb / 1024.0) else String.format("%.1f MB", mb)
    }

    private fun taskJson(t: DownloadTask): JSONObject = JSONObject()
        .put("id", t.id)
        .put("videoId", t.videoId)
        .put("title", t.title)
        .put("mode", t.mode)
        .put("progress", t.progress)
        .put("message", t.message)
        .put("error", t.error)

    private fun statusJson(): JSONObject {
        val idx = readIndex()
        val completed = JSONArray()
        val files = dir.listFiles()?.filter { it.isFile && (it.name.endsWith(".mp4") || it.name.endsWith(".m4a")) }
            ?.sortedByDescending { it.lastModified() } ?: emptyList()
        for (f in files) {
            val meta = idx.optJSONObject(f.name)
            completed.put(
                JSONObject()
                    .put("file", f.name)
                    .put("videoId", meta?.optString("videoId", "") ?: "")
                    .put("title", meta?.optString("title", f.name) ?: f.name)
                    .put("author", meta?.optString("author", "") ?: "")
                    .put("thumb", meta?.optString("thumb", "") ?: "")
                    .put("mode", meta?.optString("mode", if (f.name.endsWith(".m4a")) "audio" else "video") ?: "video")
                    .put("sizeText", formatSize(f.length()))
            )
        }
        val waitArr = JSONArray()
        val failArr = JSONArray()
        var actObj: JSONObject? = null
        synchronized(lock) {
            active?.let { actObj = taskJson(it) }
            for (t in waiting) waitArr.put(taskJson(t))
            for (t in failed) failArr.put(taskJson(t))
        }
        return JSONObject()
            .put("engineReady", true)
            .put("active", actObj ?: JSONObject.NULL)
            .put("waiting", waitArr)
            .put("failed", failArr)
            .put("completed", completed)
            .put("folder", dir.absolutePath)
    }
}
