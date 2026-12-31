package com.yuka.notes

import android.app.Application
import com.yuka.notes.data.NoteRepository
import com.yuka.notes.service.SenderService
import java.io.File

/**
 * 应用入口：只做两件事 —— 建仓库、保证通知渠道存在。
 *
 * 仓库是进程内单例（[repository]）：它持有全部状态，界面直接读它。
 * 不引 DI 框架（装不上，也不需要）。
 */
class NotesApp : Application() {

    lateinit var repository: NoteRepository
        private set

    override fun onCreate() {
        super.onCreate()
        SenderService.ensureChannels(this)
        // 数据根目录：filesDir/notedrop —— 私有目录，不受「存储权限」影响，卸载即清
        val root = File(filesDir, "notedrop")
        if (!root.exists()) root.mkdirs()
        repository = NoteRepository(this, root)
        repository.start()
    }
}
