package com.yuka.notes

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.ContextCompat
import com.yuka.notes.ui.NoteAppRoot
import com.yuka.notes.ui.theme.NoteDropTheme

/**
 * 唯一的 Activity。
 *
 * 承担三个入口：
 *  1. 正常启动 → 对话首页
 *  2. 从别的应用「分享」过来（文本/图片）→ 直接发出去（见 [handleShare] 里为什么不做二次确认）
 *  3. 点通知上的内容 → 打开到对应条目
 */
class MainActivity : ComponentActivity() {

    private val shortcut = androidx.compose.runtime.mutableStateOf<String?>(null)

    private fun handleShortcut(intent: Intent?) {
        when (intent?.action) {
            "com.yuka.notes.NOTE" -> shortcut.value = "note"
            "com.yuka.notes.CHAT" -> shortcut.value = "chat"
            else -> return
        }
        intent?.action = null
    }

    private val requestNotifications =
        registerForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
            // 拒绝了也照常工作：只是收不到通知，内容仍会同步进 App
            if (granted) maybeStartSync()
        }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()

        val repo = (application as NotesApp).repository

        setContent {
            NoteDropTheme {
                NoteAppRoot(repo, shortcut.value) { shortcut.value = null }
            }
        }

        ensureNotificationPermission()
        handleShortcut(intent)
        handleShare(intent)
        maybeStartSync()

        // 回到应用就把积压发出去（这里不依赖任何后台限制）
        repo.syncNow()
    }

    override fun onResume() {
        super.onResume()
        (application as NotesApp).repository.retryReceivedImages()
        maybeStartSync()
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handleShortcut(intent)
        handleShare(intent)
        val repo = (application as NotesApp).repository
        repo.syncNow()
        maybeStartSync()
    }

    private fun ensureNotificationPermission() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return
        val granted = ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) ==
            PackageManager.PERMISSION_GRANTED
        if (!granted) requestNotifications.launch(Manifest.permission.POST_NOTIFICATIONS)
    }

    /** 实时同步开着时才起前台服务；关掉的话「打开即同步」已经足够。 */
    private fun maybeStartSync() {
        val repo = (application as NotesApp).repository
        // 交给仓库判断：设置已同步加载完毕，所以这里读到的是真实状态
        repo.ensureSyncService()
    }

    /**
     * 处理系统分享进来的内容：**直接发出去**（速传 lane）。
     *
     * 曾经考虑过"先落成草稿、让用户确认再发"，最后否掉了：分享这个入口的价值就在于
     * "看到 → 分享 → 电脑上已经能粘了"；多一步确认就把「随手发」变回了「先想想要不要发」，
     * 而那正是这个 App 要消灭的摩擦。误触的代价也可控 —— 电脑上删掉一条就行，
     * 而且 App 会切到前台，新内容就在列表顶部，看得见。
     */
    private fun handleShare(intent: Intent?) {
        if (intent == null) return
        if (intent.action != Intent.ACTION_SEND && intent.action != Intent.ACTION_SEND_MULTIPLE) return

        val repo = (application as NotesApp).repository
        val type = intent.type ?: ""
        val text = intent.getStringExtra(Intent.EXTRA_TEXT)?.trim().orEmpty()

        val uris: List<Uri> = when (intent.action) {
            Intent.ACTION_SEND -> listOfNotNull(
                @Suppress("DEPRECATION") intent.getParcelableExtra(Intent.EXTRA_STREAM) as? Uri,
            )
            Intent.ACTION_SEND_MULTIPLE -> (
                @Suppress("DEPRECATION")
                intent.getParcelableArrayListExtra<Uri>(Intent.EXTRA_STREAM) ?: arrayListOf()
                ).toList()
            else -> emptyList()
        }

        if (text.isBlank() && uris.isEmpty()) return

        // 一次性消费这个 Intent，避免旋转屏幕/回前台时又存一遍
        intent.action = null

        // 分享过来就**直接发**，不做二次确认。
        //
        // 为什么不做成草稿：这个入口的全部意义就是"看到 → 分享 → 电脑上已经能粘了"。
        // 多一步确认，就等于把「随手发」变回「先想一下要不要发」，而那正是它要消灭的摩擦。
        // 反馈也不缺：App 会切到前台，新内容出现在列表顶部并带「已送达 / 排队中」状态。
        repo.sendText(text = text, lane = com.yuka.notes.data.Note.LANE_CHAT, imageUris = uris)
    }

    companion object {
        const val EXTRA_FOCUS_ID = "focus_id"
        const val EXTRA_OPEN_TAB = "open_tab"
    }
}