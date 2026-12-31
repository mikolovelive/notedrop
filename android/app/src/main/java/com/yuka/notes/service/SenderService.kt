package com.yuka.notes.service

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.IBinder
import androidx.core.app.NotificationCompat
import com.yuka.notes.MainActivity
import com.yuka.notes.NotesApp
import com.yuka.notes.R
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
/**
 * 同步前台服务 —— 「发出去」和「收回来」都靠它。
 *
 * 为什么必须是前台服务：
 *  1. 长轮询要保持一条连接（最长 25 秒），后台普通线程会被系统掐掉；
 *  2. 收电脑发来的内容时要在后台弹通知（Android 8+ 需要渠道，13+ 需要 POST_NOTIFICATIONS）。
 *
 * 关于 Android 14+ 的诚实说明：`dataSync` 类型的前台服务有每日时长上限，且**不允许从后台启动**。
 * 所以本服务只在「用户正在应用里做动作」时启动，进入后台久了由系统按规则处理；
 * 队列状态落盘，下次回到应用会接着发 —— 项目文档里也是这么写的，不承诺「后台永远在跑」。
 */
class SenderService : Service() {

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private var pollJob: Job? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        ensureChannels(this)
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val repo = (application as NotesApp).repository
        startForeground(NOTIFICATION_ID, buildProgressNotification(this, "正在同步…", repo.pending.size))

        if (pollJob?.isActive != true) {
            pollJob = scope.launch {
                // 先把队列清空（尽快让用户看到「已送达」）
                repo.syncNow()

                if (!repo.settings.realtimeSync) {
                    updateNotification("同步完成（实时接收已关）", 0)
                    delay(600)
                    stopSelfSafely()
                    return@launch
                }

                // 然后进入长轮询循环：收到内容就通知，收不到就继续等
                var idleRounds = 0
                while (isActive) {
                    val received = try {
                        repo.pollOnce(waitSeconds = 25)
                    } catch (e: Exception) {
                        -1
                    }
                    when {
                        received > 0 -> {
                            idleRounds = 0
                            notifyIncoming(repo)
                            updateNotification("已连接 · 正在接收", 0)
                        }
                        received < 0 -> {
                            // 配置问题（令牌/地址）：继续轮询没意义，如实提示后停下
                            updateNotification("同步已停止：${repo.lastError.ifBlank { "配置有误" }}", 0)
                            stopSelfSafely()
                            return@launch
                        }
                        else -> {
                            idleRounds++
                            if (idleRounds % 6 == 0) updateNotification("已连接 · 等待中", repo.pending.size)
                            // 队列里又攒了新东西（用户刚在应用里发的）就顺手推一次
                            if (repo.hasPending()) repo.syncNow()
                        }
                    }
                    delay(400)
                }
            }
        }
        return START_STICKY
    }

    /** 反复推送到队列空或没有可重试的为止（退避到点的会自然停下）。 */
    private suspend fun CoroutineScope.drainQueue(repo: com.yuka.notes.data.NoteRepository) {
        var rounds = 0
        while (isActive && repo.hasPending() && rounds < 8) {
            rounds++
            repo.syncNow()
            delay(1200)
            updateNotification(
                if (repo.pending.isEmpty()) "已同步" else "发送中 · 还剩 ${repo.pending.size} 条",
                repo.pending.size,
            )
        }
    }

    private fun notifyIncoming(repo: com.yuka.notes.data.NoteRepository) {
        // 只弹**这次真正收到**的那条。不要再去本地找「最新的电脑消息」：
        // 那样在没收到新内容时会把上一条旧消息反复弹出来（发送时的通道回包就会触发它）。
        val latest = repo.lastIncoming ?: return
        val text = if (latest.text.isNotBlank()) latest.text else "（图片）"
        val notification = NotificationCompat.Builder(this, CHANNEL_INCOMING)
            .setSmallIcon(R.drawable.ic_stat_notes)
            .setContentTitle("电脑发来一条")
            .setContentText(text.take(120))
            .setStyle(NotificationCompat.BigTextStyle().bigText(text.take(600)))
            .setAutoCancel(true)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setContentIntent(openAppIntent(latest.id))
            .addAction(0, "复制", copyActionIntent(text))
            .build()
        manager().notify(INCOMING_ID, notification)
    }

    private fun openAppIntent(focusId: String): PendingIntent {
        val intent = Intent(this, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP
            putExtra(MainActivity.EXTRA_FOCUS_ID, focusId)
            putExtra(MainActivity.EXTRA_OPEN_TAB, 0)
        }
        return PendingIntent.getActivity(
            this,
            focusId.hashCode(),
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or pendingIntentFlag(),
        )
    }

    /** 通知上的「复制」：直接把文字塞进剪贴板（不算前台服务，只是动作）。 */
    private fun copyActionIntent(text: String): PendingIntent {
        val intent = Intent(this, CopyReceiver::class.java).apply {
            action = CopyReceiver.ACTION_COPY
            putExtra(CopyReceiver.EXTRA_TEXT, text)
        }
        return PendingIntent.getBroadcast(
            this,
            text.hashCode(),
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or pendingIntentFlag(),
        )
    }

    private fun updateNotification(text: String, pending: Int) {
        manager().notify(NOTIFICATION_ID, buildProgressNotification(this, text, pending))
    }

    private fun stopSelfSafely() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
            stopForeground(STOP_FOREGROUND_DETACH)
        } else {
            @Suppress("DEPRECATION")
            stopForeground(false)
        }
        stopSelf()
    }

    override fun onDestroy() {
        scope.cancel()
        super.onDestroy()
    }

    companion object {
        const val CHANNEL_PROGRESS = "notedrop_sync"
        const val CHANNEL_INCOMING = "notedrop_incoming"
        const val NOTIFICATION_ID = 8801
        const val INCOMING_ID = 8802

        fun pendingIntentFlag(): Int =
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) PendingIntent.FLAG_IMMUTABLE else 0

        fun ensureChannels(context: Context) {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
            val nm = context.getSystemService(NotificationManager::class.java) ?: return
            if (nm.getNotificationChannel(CHANNEL_PROGRESS) == null) {
                nm.createNotificationChannel(
                    NotificationChannel(
                        CHANNEL_PROGRESS,
                        "同步状态",
                        NotificationManager.IMPORTANCE_LOW,
                    ).apply { description = "显示正在发送/正在接收" },
                )
            }
            if (nm.getNotificationChannel(CHANNEL_INCOMING) == null) {
                nm.createNotificationChannel(
                    NotificationChannel(
                        CHANNEL_INCOMING,
                        "电脑发来的内容",
                        NotificationManager.IMPORTANCE_HIGH,
                    ).apply { description = "电脑发来内容时提醒，可一键复制" },
                )
            }
        }

        fun buildProgressNotification(context: Context, text: String, pending: Int): Notification {
            val intent = Intent(context, MainActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP
            }
            val pi = PendingIntent.getActivity(
                context,
                0,
                intent,
                PendingIntent.FLAG_UPDATE_CURRENT or pendingIntentFlag(),
            )
            return NotificationCompat.Builder(context, CHANNEL_PROGRESS)
                .setSmallIcon(R.drawable.ic_stat_notes)
                .setContentTitle("随记")
                .setContentText(text)
                .setOngoing(true)
                .setPriority(NotificationCompat.PRIORITY_LOW)
                .setContentIntent(pi)
                .addAction(0, "写随记", com.yuka.notes.QuickWidget.composeIntent(context, true))
                .addAction(0, "速传", com.yuka.notes.QuickWidget.composeIntent(context, false))
                .build()
        }

        /** 启动方式统一在这里，界面只调这一个方法（避免各处各写一遍 startForegroundService 兼容代码）。 */
        fun start(context: Context) {
            val intent = Intent(context, SenderService::class.java)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                context.startForegroundService(intent)
            } else {
                context.startService(intent)
            }
        }

        fun stop(context: Context) {
            context.stopService(Intent(context, SenderService::class.java))
        }
    }

    private fun manager(): NotificationManager =
        getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
}
