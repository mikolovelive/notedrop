package com.yuka.notes.service

import android.content.BroadcastReceiver
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.widget.Toast

/**
 * 通知栏「复制」按钮的落地实现。
 *
 * 为什么用 BroadcastReceiver 而不是直接在通知里做：通知动作只能是 Intent，
 * 剪贴板操作需要一个能拿到 Context 的执行者。用 receiver 最轻，且不需要拉起整个界面。
 */
class CopyReceiver : BroadcastReceiver() {

    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != ACTION_COPY) return
        val text = intent.getStringExtra(EXTRA_TEXT) ?: return
        try {
            val cm = context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
            cm.setPrimaryClip(ClipData.newPlainText("NoteDrop", text))
            Toast.makeText(context, "已复制", Toast.LENGTH_SHORT).show()
        } catch (e: Exception) {
            Toast.makeText(context, "复制失败", Toast.LENGTH_SHORT).show()
        }
    }

    companion object {
        const val ACTION_COPY = "com.yuka.notes.action.COPY"
        const val EXTRA_TEXT = "text"
    }
}
