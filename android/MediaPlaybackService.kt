package app.myut.mobile

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.media.session.MediaSession
import android.os.Build
import android.os.IBinder

class MediaPlaybackService : Service() {
    companion object {
        const val CHANNEL_ID = "myut_media_playback"
        const val NOTIF_ID = 101
        const val ACTION_UPDATE = "app.myut.mobile.MEDIA_UPDATE"
        const val ACTION_PREV = "app.myut.mobile.MEDIA_PREV"
        const val ACTION_TOGGLE = "app.myut.mobile.MEDIA_TOGGLE"
        const val ACTION_NEXT = "app.myut.mobile.MEDIA_NEXT"
        const val ACTION_STOP = "app.myut.mobile.MEDIA_STOP"

        @Volatile var sessionToken: MediaSession.Token? = null
        @Volatile var title: String = "MyUT"
        @Volatile var author: String = ""
        @Volatile var isPlaying: Boolean = false
        @Volatile var actionListener: ((String) -> Unit)? = null
        @Volatile var running: Boolean = false

        fun startOrUpdate(ctx: Context) {
            val i = Intent(ctx, MediaPlaybackService::class.java).setAction(ACTION_UPDATE)
            runCatching {
                if (Build.VERSION.SDK_INT >= 26) ctx.startForegroundService(i)
                else ctx.startService(i)
            }
        }

        fun stop(ctx: Context) {
            if (!running) return
            running = false
            runCatching { ctx.stopService(Intent(ctx, MediaPlaybackService::class.java)) }
        }
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        running = true
        if (Build.VERSION.SDK_INT >= 26) {
            val nm = getSystemService(NotificationManager::class.java)
            if (nm?.getNotificationChannel(CHANNEL_ID) == null) {
                val ch = NotificationChannel(CHANNEL_ID, "后台播放", NotificationManager.IMPORTANCE_LOW).apply {
                    description = "MyUT 后台与锁屏媒体控制"
                    setShowBadge(false)
                }
                nm?.createNotificationChannel(ch)
            }
        }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val act = intent?.action ?: ACTION_UPDATE
        if (act != ACTION_UPDATE) {
            actionListener?.invoke(act)
            if (act == ACTION_STOP) {
                stopForeground(STOP_FOREGROUND_REMOVE)
                stopSelf()
                return START_NOT_STICKY
            }
        }
        val notif = buildNotification()
        runCatching {
            if (Build.VERSION.SDK_INT >= 29) {
                startForeground(NOTIF_ID, notif, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK)
            } else {
                startForeground(NOTIF_ID, notif)
            }
        }
        return START_NOT_STICKY
    }

    private fun pending(action: String, code: Int): PendingIntent {
        val i = Intent(this, MediaPlaybackService::class.java).setAction(action)
        val flags = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        return if (Build.VERSION.SDK_INT >= 26) PendingIntent.getForegroundService(this, code, i, flags)
        else PendingIntent.getService(this, code, i, flags)
    }

    private fun buildNotification(): Notification {
        val launch = Intent(this, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
        }
        val openPending = PendingIntent.getActivity(this, 0, launch, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
        val style = Notification.MediaStyle().setShowActionsInCompactView(0, 1, 2)
        sessionToken?.let { style.setMediaSession(it) }
        val playIcon = if (isPlaying) android.R.drawable.ic_media_pause else android.R.drawable.ic_media_play
        val playText = if (isPlaying) "暂停" else "播放"

        return Notification.Builder(this, CHANNEL_ID)
            .setSmallIcon(playIcon)
            .setContentTitle(title.ifBlank { "MyUT" })
            .setContentText(author.ifBlank { if (isPlaying) "正在播放" else "已暂停" })
            .setContentIntent(openPending)
            .setOngoing(isPlaying)
            .setOnlyAlertOnce(true)
            .setStyle(style)
            .addAction(Notification.Action.Builder(android.R.drawable.ic_media_previous, "上一条", pending(ACTION_PREV, 1)).build())
            .addAction(Notification.Action.Builder(playIcon, playText, pending(ACTION_TOGGLE, 2)).build())
            .addAction(Notification.Action.Builder(android.R.drawable.ic_media_next, "下一条", pending(ACTION_NEXT, 3)).build())
            .addAction(Notification.Action.Builder(android.R.drawable.ic_menu_close_clear_cancel, "关闭", pending(ACTION_STOP, 4)).build())
            .build()
    }

    override fun onDestroy() {
        running = false
        super.onDestroy()
    }
}
