package app.myut.mobile

import android.app.Activity
import android.app.PictureInPictureParams
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.ActivityInfo
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.media.MediaMetadata
import android.media.session.MediaSession
import android.media.session.PlaybackState
import android.net.Uri
import android.os.Build
import android.util.Rational
import android.view.Gravity
import android.view.TextureView
import android.view.View
import android.view.WindowInsets
import android.view.WindowInsetsController
import android.widget.FrameLayout
import androidx.media3.common.MediaItem
import androidx.media3.common.PlaybackException
import androidx.media3.common.PlaybackParameters
import androidx.media3.common.Player
import androidx.media3.common.VideoSize
import androidx.media3.datasource.FileDataSource
import androidx.media3.exoplayer.DefaultLoadControl
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.hls.HlsMediaSource
import androidx.media3.exoplayer.source.MergingMediaSource
import androidx.media3.exoplayer.source.ProgressiveMediaSource
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.util.concurrent.Executors

internal class PlaybackController(
    private val activity: Activity,
    private val container: FrameLayout,
    private val emitEvent: (String, JSONObject) -> Unit
) {
    private val resolverPool = Executors.newSingleThreadExecutor()
    private val videoStage = FrameLayout(activity).apply {
        setBackgroundColor(android.graphics.Color.BLACK)
        visibility = View.GONE
    }
    private val texture = TextureView(activity)
    private var exo: ExoPlayer? = null
    private var mediaSession: MediaSession? = null
    private var audioFocusReq: AudioFocusRequest? = null
    private val audioManager by lazy { activity.getSystemService(AudioManager::class.java) }

    @Volatile private var currentVideoId: String = ""
    @Volatile private var currentTitle: String = ""
    @Volatile private var currentAuthor: String = ""
    @Volatile private var currentQuality: String = ""
    @Volatile private var currentEngine: String = ""
    @Volatile private var resolved: ResolvedPlayback? = null
    @Volatile private var bgPlayEnabled: Boolean = true
    @Volatile private var autoPipEnabled: Boolean = true
    @Volatile private var isFullscreen: Boolean = false
    @Volatile private var isAudioOnly: Boolean = false
    @Volatile private var activeSessionSeq: Int = 0
    @Volatile private var endedSent: Boolean = false
    @Volatile private var lastError: String = ""
    @Volatile private var fallbackTried: Boolean = false
    @Volatile private var videoWidth: Int = 16
    @Volatile private var videoHeight: Int = 9
    @Volatile private var stageWidth: Int = 1
    @Volatile private var stageHeight: Int = 1

    private val noisyReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) {
            if (intent?.action == AudioManager.ACTION_AUDIO_BECOMING_NOISY) {
                activity.runOnUiThread { exo?.playWhenReady = false }
            }
        }
    }

    init {
        videoStage.addView(texture, FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT, Gravity.CENTER))
        container.addView(videoStage, 0, FrameLayout.LayoutParams(1, 1))
        val filter = IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY)
        if (Build.VERSION.SDK_INT >= 33) activity.registerReceiver(noisyReceiver, filter, Context.RECEIVER_NOT_EXPORTED)
        else activity.registerReceiver(noisyReceiver, filter)

        MediaPlaybackService.actionListener = { act ->
            activity.runOnUiThread {
                when (act) {
                    MediaPlaybackService.ACTION_TOGGLE -> exo?.let { it.playWhenReady = !it.playWhenReady }
                    MediaPlaybackService.ACTION_NEXT -> emitEvent("playbackAction", JSONObject().put("action", "next"))
                    MediaPlaybackService.ACTION_PREV -> emitEvent("playbackAction", JSONObject().put("action", "prev"))
                    MediaPlaybackService.ACTION_STOP -> {
                        stopInternal()
                        emitEvent("playbackAction", JSONObject().put("action", "close"))
                    }
                }
            }
        }
    }

    private fun ensurePlayer(): ExoPlayer {
        exo?.let { return it }
        val loadControl = DefaultLoadControl.Builder()
            .setBufferDurationsMs(15000, 45000, 1000, 1800)
            .build()
        val p = ExoPlayer.Builder(activity).setLoadControl(loadControl).build()
        p.setVideoTextureView(texture)
        p.addListener(object : Player.Listener {
            override fun onPlaybackStateChanged(playbackState: Int) {
                if (playbackState == Player.STATE_READY) lastError = ""
                if (playbackState == Player.STATE_ENDED && !endedSent) {
                    endedSent = true
                    emitEvent("playback", stateJson(ended = true))
                } else {
                    emitEvent("playback", stateJson())
                }
                syncNotification()
            }

            override fun onIsPlayingChanged(isPlaying: Boolean) {
                if (isPlaying) lastError = ""
                syncNotification()
                emitEvent("playback", stateJson())
            }

            override fun onVideoSizeChanged(videoSize: VideoSize) {
                if (videoSize.width > 0 && videoSize.height > 0) {
                    videoWidth = videoSize.width
                    videoHeight = videoSize.height
                    applyVideoAspectRatio()
                }
            }

            override fun onPlayerError(error: PlaybackException) {
                val res = resolved
                val muxed = res?.variants?.firstOrNull { !it.isHls && it.audioUrl.isBlank() }
                if (!fallbackTried && muxed != null && !isAudioOnly) {
                    fallbackTried = true
                    lastError = ""
                    loadVariantOnUi(muxed, (exo?.currentPosition ?: 0L) / 1000.0, exo?.playbackParameters?.speed ?: 1f)
                    return
                }
                val causeMsg = error.cause?.message?.take(40) ?: ""
                lastError = if (causeMsg.isNotBlank()) "${error.errorCodeName} ($causeMsg)" else error.errorCodeName
                emitEvent("playback", stateJson())
            }
        })
        exo = p

        val ms = MediaSession(activity, "MyUTSession").apply {
            setCallback(object : MediaSession.Callback() {
                override fun onPlay() { p.playWhenReady = true }
                override fun onPause() { p.playWhenReady = false }
                override fun onSkipToNext() { emitEvent("playbackAction", JSONObject().put("action", "next")) }
                override fun onSkipToPrevious() { emitEvent("playbackAction", JSONObject().put("action", "prev")) }
                override fun onSeekTo(pos: Long) { p.seekTo(pos) }
            })
            isActive = true
        }
        mediaSession = ms
        MediaPlaybackService.sessionToken = ms.sessionToken
        return p
    }

    private fun requestAudioFocus() {
        val attrs = AudioAttributes.Builder()
            .setUsage(AudioAttributes.USAGE_MEDIA)
            .setContentType(AudioAttributes.CONTENT_TYPE_MOVIE)
            .build()
        val req = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN)
            .setAudioAttributes(attrs)
            .setOnAudioFocusChangeListener { change ->
                activity.runOnUiThread {
                    if (change == AudioManager.AUDIOFOCUS_LOSS || change == AudioManager.AUDIOFOCUS_LOSS_TRANSIENT) {
                        exo?.playWhenReady = false
                    }
                }
            }
            .build()
        audioFocusReq = req
        audioManager?.requestAudioFocus(req)
    }

    private fun syncNotification() {
        val p = exo
        val playing = p?.isPlaying == true
        MediaPlaybackService.title = currentTitle
        MediaPlaybackService.author = currentAuthor
        MediaPlaybackService.isPlaying = playing

        mediaSession?.setMetadata(
            MediaMetadata.Builder()
                .putString(MediaMetadata.METADATA_KEY_TITLE, currentTitle)
                .putString(MediaMetadata.METADATA_KEY_ARTIST, currentAuthor)
                .build()
        )
        val state = if (playing) PlaybackState.STATE_PLAYING else PlaybackState.STATE_PAUSED
        mediaSession?.setPlaybackState(
            PlaybackState.Builder()
                .setActions(
                    PlaybackState.ACTION_PLAY or PlaybackState.ACTION_PAUSE or
                        PlaybackState.ACTION_PLAY_PAUSE or PlaybackState.ACTION_SKIP_TO_NEXT or
                        PlaybackState.ACTION_SKIP_TO_PREVIOUS or PlaybackState.ACTION_SEEK_TO
                )
                .setState(state, p?.currentPosition ?: 0L, p?.playbackParameters?.speed ?: 1f)
                .build()
        )
        if (bgPlayEnabled && currentVideoId.isNotBlank() && (playing || MediaPlaybackService.running)) {
            MediaPlaybackService.startOrUpdate(activity)
        }
    }

    private fun applyVideoAspectRatio() {
        val sw = stageWidth
        val sh = stageHeight
        val vw = videoWidth
        val vh = videoHeight
        if (sw <= 1 || sh <= 1 || vw <= 0 || vh <= 0) return
        val stageRatio = sw.toDouble() / sh.toDouble()
        val videoRatio = vw.toDouble() / vh.toDouble()
        val (tw, th) = if (videoRatio > stageRatio) {
            sw to (sw / videoRatio).toInt().coerceAtLeast(1)
        } else {
            (sh * videoRatio).toInt().coerceAtLeast(1) to sh
        }
        val lp = FrameLayout.LayoutParams(tw, th, Gravity.CENTER)
        texture.layoutParams = lp
    }

    private fun pickVariant(res: ResolvedPlayback, requested: String, audioOnly: Boolean): StreamVariant? {
        if (audioOnly) return res.audioStream ?: res.variants.firstOrNull()
        val exact = res.variants.firstOrNull { it.label.equals(requested, ignoreCase = true) }
        if (exact != null) return exact
        val targetH = requested.replace("p", "", ignoreCase = true).toIntOrNull()
        if (targetH != null) {
            val nonHls = res.variants.filter { !it.isHls && it.height > 0 }
            val under = nonHls.filter { it.height <= targetH }.maxByOrNull { it.height }
            if (under != null) return under
            val closest = nonHls.minByOrNull { kotlin.math.abs(it.height - targetH) }
            if (closest != null) return closest
        }
        return res.variants.firstOrNull { !it.isHls } ?: res.variants.firstOrNull() ?: res.audioStream
    }

    private fun loadVariantOnUi(variant: StreamVariant, startSec: Double, speed: Float) {
        val p = ensurePlayer()
        requestAudioFocus()
        val factory = ProxyHttpDataSource.Factory(variant.userAgent)
        val source = when {
            variant.isAudioOnly -> ProgressiveMediaSource.Factory(factory).createMediaSource(MediaItem.fromUri(Uri.parse(variant.audioUrl)))
            variant.isHls -> HlsMediaSource.Factory(factory).createMediaSource(MediaItem.fromUri(Uri.parse(variant.videoUrl)))
            variant.audioUrl.isNotBlank() -> {
                val vSrc = ProgressiveMediaSource.Factory(factory).createMediaSource(MediaItem.fromUri(Uri.parse(variant.videoUrl)))
                val aSrc = ProgressiveMediaSource.Factory(factory).createMediaSource(MediaItem.fromUri(Uri.parse(variant.audioUrl)))
                MergingMediaSource(true, vSrc, aSrc)
            }
            else -> ProgressiveMediaSource.Factory(factory).createMediaSource(MediaItem.fromUri(Uri.parse(variant.videoUrl)))
        }
        endedSent = false
        lastError = ""
        currentQuality = variant.label
        p.setMediaSource(source)
        p.playbackParameters = PlaybackParameters(speed.coerceIn(0.25f, 3f))
        p.prepare()
        if (startSec > 1.0) p.seekTo((startSec * 1000).toLong())
        p.playWhenReady = true
        videoStage.visibility = if (isAudioOnly) View.GONE else View.VISIBLE
        syncNotification()
    }

    fun handleCommand(args: JSONObject): JSONObject {
        return when (args.optString("action")) {
            "play" -> {
                val videoId = args.optString("videoId", "")
                val reqQuality = args.optString("quality", "1080")
                val audioOnly = args.optBoolean("audioOnly", false)
                val startSec = args.optDouble("startSec", 0.0)
                val speed = args.optDouble("speed", 1.0).toFloat()
                currentVideoId = videoId
                currentTitle = args.optString("title", "")
                currentAuthor = args.optString("author", "")
                bgPlayEnabled = args.optBoolean("bgPlay", true)
                autoPipEnabled = args.optBoolean("autoPip", true)
                isAudioOnly = audioOnly
                fallbackTried = false
                lastError = ""
                val seq = ++activeSessionSeq

                val res = YouTubeApi.resolvePlayback(videoId)
                if (res == null || seq != activeSessionSeq) {
                    return JSONObject().put("ok", false).put("error", "未解析到可用流")
                }
                resolved = res
                currentEngine = res.engine
                if (res.title.isNotBlank()) currentTitle = res.title
                if (res.author.isNotBlank()) currentAuthor = res.author
                val picked = pickVariant(res, reqQuality, audioOnly)
                    ?: return JSONObject().put("ok", false).put("error", "无兼容格式")

                activity.runOnUiThread {
                    if (seq == activeSessionSeq) loadVariantOnUi(picked, startSec, speed)
                }

                val qArr = JSONArray()
                for (v in res.variants) qArr.put(v.label)
                JSONObject()
                    .put("ok", true)
                    .put("quality", picked.label)
                    .put("qualities", qArr)
                    .put("engine", res.engine)
                    .put("durationSec", res.durationSec)
                    .put("subtitles", res.subtitles)
            }

            "playLocal" -> {
                val name = args.optString("file", "")
                val file = File(File(activity.filesDir, "downloads"), File(name).name)
                if (!file.isFile) return JSONObject().put("ok", false).put("error", "离线文件不存在")
                currentVideoId = args.optString("videoId", name)
                currentTitle = args.optString("title", name)
                currentAuthor = args.optString("author", "离线视频")
                currentEngine = "离线本地"
                bgPlayEnabled = args.optBoolean("bgPlay", true)
                autoPipEnabled = args.optBoolean("autoPip", true)
                isAudioOnly = name.endsWith(".m4a", ignoreCase = true)
                val speed = args.optDouble("speed", 1.0).toFloat()
                activity.runOnUiThread {
                    val p = ensurePlayer()
                    requestAudioFocus()
                    val src = ProgressiveMediaSource.Factory(FileDataSource.Factory())
                        .createMediaSource(MediaItem.fromUri(Uri.fromFile(file)))
                    endedSent = false
                    p.setMediaSource(src)
                    p.playbackParameters = PlaybackParameters(speed.coerceIn(0.25f, 3f))
                    p.prepare()
                    p.playWhenReady = true
                    videoStage.visibility = if (isAudioOnly) View.GONE else View.VISIBLE
                    syncNotification()
                }
                JSONObject().put("ok", true).put("quality", if (isAudioOnly) "纯音频" else "本地").put("engine", "离线本地")
            }

            "quality" -> {
                val res = resolved ?: return JSONObject().put("ok", false).put("error", "no_session")
                val q = args.optString("quality", "1080")
                val audioOnly = args.optBoolean("audioOnly", false)
                val startSec = args.optDouble("startSec", 0.0)
                isAudioOnly = audioOnly
                val picked = pickVariant(res, q, audioOnly) ?: return JSONObject().put("ok", false)
                activity.runOnUiThread {
                    loadVariantOnUi(picked, startSec, exo?.playbackParameters?.speed ?: 1f)
                }
                JSONObject().put("ok", true).put("quality", picked.label).put("engine", res.engine)
            }

            "pause" -> {
                activity.runOnUiThread { exo?.playWhenReady = false }
                JSONObject().put("ok", true).put("playing", false)
            }

            "resume" -> {
                activity.runOnUiThread {
                    exo?.let { p ->
                        if (p.playbackState == Player.STATE_IDLE) p.prepare()
                        else if (p.playbackState == Player.STATE_ENDED) p.seekTo(0)
                        p.playWhenReady = true
                    }
                }
                JSONObject().put("ok", true).put("playing", true)
            }

            "seek" -> {
                val sec = args.optDouble("sec", 0.0).coerceAtLeast(0.0)
                activity.runOnUiThread { exo?.seekTo((sec * 1000).toLong()) }
                JSONObject().put("ok", true)
            }

            "speed" -> {
                val rate = args.optDouble("rate", 1.0).toFloat().coerceIn(0.25f, 3f)
                activity.runOnUiThread { exo?.playbackParameters = PlaybackParameters(rate) }
                JSONObject().put("ok", true)
            }

            "bounds" -> {
                val visible = args.optBoolean("visible", false) && !isAudioOnly
                val dpr = args.optDouble("dpr", activity.resources.displayMetrics.density.toDouble())
                val x = (args.optDouble("x", 0.0) * dpr).toInt()
                val y = (args.optDouble("y", 0.0) * dpr).toInt()
                val w = (args.optDouble("w", 0.0) * dpr).toInt().coerceAtLeast(1)
                val h = (args.optDouble("h", 0.0) * dpr).toInt().coerceAtLeast(1)
                activity.runOnUiThread {
                    if (!visible) {
                        videoStage.visibility = View.GONE
                    } else {
                        stageWidth = w
                        stageHeight = h
                        val lp = (videoStage.layoutParams as? FrameLayout.LayoutParams) ?: FrameLayout.LayoutParams(w, h)
                        lp.width = w
                        lp.height = h
                        lp.leftMargin = x
                        lp.topMargin = y
                        videoStage.layoutParams = lp
                        videoStage.visibility = View.VISIBLE
                        applyVideoAspectRatio()
                        exo?.setVideoTextureView(texture)
                    }
                }
                JSONObject().put("ok", true)
            }

            "fullscreen" -> {
                val enabled = args.optBoolean("enabled", false)
                isFullscreen = enabled
                activity.runOnUiThread { applyFullscreen(enabled) }
                JSONObject().put("ok", true)
            }

            "pip" -> {
                activity.runOnUiThread { tryEnterPip() }
                JSONObject().put("ok", true)
            }

            "stop" -> {
                activity.runOnUiThread { stopInternal() }
                JSONObject().put("ok", true)
            }

            "state" -> stateJson()
            else -> JSONObject().put("ok", false)
        }
    }

    private fun applyFullscreen(enabled: Boolean) {
        activity.requestedOrientation = if (enabled) {
            ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
        } else {
            ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
        }
        if (enabled) {
            container.setPadding(0, 0, 0, 0)
        } else {
            container.requestApplyInsets()
        }
        if (Build.VERSION.SDK_INT >= 30) {
            val ctrl = activity.window.insetsController
            if (enabled) {
                ctrl?.hide(WindowInsets.Type.statusBars() or WindowInsets.Type.navigationBars())
                ctrl?.systemBarsBehavior = WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
            } else {
                ctrl?.show(WindowInsets.Type.statusBars() or WindowInsets.Type.navigationBars())
            }
        }
    }

    fun isInFullscreen(): Boolean = isFullscreen

    fun tryEnterPip(): Boolean {
        if (currentVideoId.isBlank() || exo?.isPlaying != true || isAudioOnly) return false
        return runCatching {
            val params = PictureInPictureParams.Builder()
                .setAspectRatio(Rational(16, 9))
                .build()
            activity.enterPictureInPictureMode(params)
        }.getOrDefault(false)
    }

    fun onUserLeaveHint() {
        if (autoPipEnabled && exo?.isPlaying == true && !isAudioOnly) {
            tryEnterPip()
        }
    }

    fun onPause() {
        if (!bgPlayEnabled && !activity.isInPictureInPictureMode) {
            exo?.playWhenReady = false
        }
    }

    private fun stopInternal() {
        activeSessionSeq++
        currentVideoId = ""
        resolved = null
        exo?.stop()
        exo?.clearMediaItems()
        videoStage.visibility = View.GONE
        if (isFullscreen) {
            isFullscreen = false
            applyFullscreen(false)
        }
        MediaPlaybackService.stop(activity)
    }

    private fun stateJson(ended: Boolean = false): JSONObject {
        val out = JSONObject()
        val latch = java.util.concurrent.CountDownLatch(1)
        activity.runOnUiThread {
            val p = exo
            val durMs = p?.duration?.takeIf { it > 0 } ?: 0L
            val posMs = p?.currentPosition?.coerceAtLeast(0L) ?: 0L
            out.put("videoId", currentVideoId)
                .put("playing", p?.isPlaying == true)
                .put("buffering", p?.playbackState == Player.STATE_BUFFERING)
                .put("positionSec", posMs / 1000.0)
                .put("durationSec", durMs / 1000.0)
                .put("speed", p?.playbackParameters?.speed?.toDouble() ?: 1.0)
                .put("quality", currentQuality)
                .put("engine", currentEngine)
                .put("fullscreen", isFullscreen)
                .put("ended", ended)
                .put("error", lastError)
            latch.countDown()
        }
        runCatching { latch.await(400, java.util.concurrent.TimeUnit.MILLISECONDS) }
        return out
    }

    fun destroy() {
        runCatching { activity.unregisterReceiver(noisyReceiver) }
        audioFocusReq?.let { runCatching { audioManager?.abandonAudioFocusRequest(it) } }
        stopInternal()
        exo?.release()
        exo = null
        mediaSession?.release()
        mediaSession = null
        resolverPool.shutdownNow()
    }
}
