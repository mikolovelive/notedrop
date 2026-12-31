package com.yuka.notes.data

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.net.Uri
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.yuka.notes.net.NoteClient
import java.io.File
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

/**
 * 应用状态与业务动作的唯一入口。
 *
 * 用 Compose 的 [mutableStateOf] 直接暴露状态：界面只读这里的属性，不自己维护副本
 * （一份状态的副本就是一次不一致的机会）。
 *
 * 线程模型（简单但明确）：
 *  - 所有网络/落盘动作都提交到单线程执行器：天然串行，不需要给存储加锁，
 *    也避免「两次同步同时改游标」这种最容易出的错。
 *  - 只有这个执行器会改 [notes] / [pending] 等状态；Compose 侧读状态是线程安全的。
 */
class NoteRepository(private val appContext: Context, private val root: File) {

    /* ------------------------------------------------------------------ 状态 */

    var notes by mutableStateOf<List<Note>>(emptyList())
        private set
    var categories by mutableStateOf<List<String>>(CategoryStore.DEFAULT_CATEGORIES)
        private set
    var pending by mutableStateOf<Map<String, QueueStore.Item>>(emptyMap())
        private set
    private var settingsRevision by mutableStateOf(0)
    private var currentSettings = createSettings()
    var settings: Settings
        get() { settingsRevision; return currentSettings }
        private set(value) { currentSettings = value; settingsRevision++ }
    private fun createSettings() = Settings(File(root, "settings.json")) { settingsRevision++ }
    var desktopAck by mutableStateOf(0L)
        private set
    var online by mutableStateOf(false)
        private set
    var statusLine by mutableStateOf("")
        private set
    var lastError by mutableStateOf("")
        private set
    var storeBadLines by mutableStateOf(0)
        private set
    var syncing by mutableStateOf(false)
        private set
    var pairingRevision by mutableStateOf(0)
        private set
    var pairingMessage by mutableStateOf("")
        private set
    var modeSyncStatus by mutableStateOf("")
        private set
    val pairingPresets: List<Settings.PairingPreset> get() {
        pairingRevision
        return settings.pairingPresets
    }
    @Volatile private var connectionEpoch = 0L

    /** 界面用来显示「这条现在处于什么状态」。 */
    val queueItems: List<QueueStore.Item> get() = pending.values.toList()

    /* ------------------------------------------------------------------ 依赖 */

    private val noteStore = NoteStore(root)
    private val categoryStore = CategoryStore(root)
    private val queueStore = QueueStore(File(root, "queue.json"), root)
    private val attachments = AttachmentStore(root)
    private val imageVisibility = ImageVisibility(File(root, "image-visibility.json"))
    private val client = NoteClient(
        baseUrlProvider = { settings.baseUrl },
        tokenProvider = { settings.token },
        relayModeProvider = { settings.relayMode },
        modeSignalProvider = { settings.modeSignal() },
    )
    private val io = Executors.newSingleThreadExecutor { r -> Thread(r, "notedrop-io") }
    private val settingsIo = Executors.newSingleThreadExecutor { r -> Thread(r, "notedrop-settings") }
    private val syncRunning = AtomicBoolean(false)
    private val receiveQueued = AtomicBoolean(false)
    var receivingImages by mutableStateOf(false)
        private set
    private val autoSaveAttempts = HashMap<String, Long>()
    private var attachmentBytesState by mutableStateOf(0L)
    private var lastStorageStatsAt = 0L
    private var publishedModeSequence = 0L
    private var publishedGeneralCatAt = 0L
    private var lastImageRepairAt = 0L
    private var imageRevision by mutableStateOf(0)

    /* ------------------------------------------------------------------ 初始化 */

    /**
     * 启动。
     *
     * 注意 [Settings] 是**同步**读完的，其余（笔记、队列、网络）才丢到 IO 线程：
     * 因为 Activity 的首帧和「要不要起同步服务」都依赖 isPaired，异步加载会让这两处
     * 读到还没加载的空设置 —— 这正是「配对成功但收不到电脑发来的内容」的成因。
     * 设置文件只有几百字节，同步读的代价可以忽略。
     */
    fun start() {
        settings = createSettings().load()
        settings.refreshModeSequence()
        submit {
            runCatching { imageVisibility.load() }.onFailure { lastError = it.message ?: "图片操作记录无法读取" }
            runCatching { categoryStore.load() }.onFailure { lastError = it.message ?: "分类目录无法读取" }
            noteStore.load()
            // A previous process may have exited during the undo window. Finish only
            // already-confirmed single-picture deletions; sender metadata stays intact.
            noteStore.all().filter { it.isFromDesktop }.forEach { note ->
                note.images.filter { imageVisibility.isHidden(note.id, it.name) }.forEach { ref ->
                    if (!attachments.deleteImage(note.id, ref.name)) lastError = "部分已删除图片的缓存未能清理"
                }
            }
            if (!noteStore.migrateModeStorage()) lastError = "旧历史未能完整分区，原始记录已保留。"
            queueStore.load()
            refresh()
            storeBadLines = noteStore.badLineCount
            submit { migrateGalleryImages() }
            if (settings.isPaired) {
                pingInternal()
                syncNow()
            } else {
                statusLine = "还没配对：设置 → 粘贴电脑上的配对串"
            }
        }
    }

    /** 重新从磁盘读一遍内存状态（所有写操作之后都要调一次）。 */
    private fun refresh() {
        val now = System.currentTimeMillis()
        if (now - lastStorageStatsAt > 1000) { attachmentBytesState = attachments.totalBytes(); lastStorageStatsAt = now }
        notes = noteStore.visibleNotes(localOnly = !settings.relayMode).mapNotNull(imageVisibility::visible)
        categories = categoryStore.list(localOnly = !settings.relayMode)
        pending = queueStore.all().filter { noteStore.get(it.id)?.localOnly == !settings.relayMode }.associateBy { it.id }
    }

    fun submit(action: () -> Unit) {
        io.execute {
            try {
                action()
            } catch (e: Exception) {
                lastError = e.message ?: e.javaClass.simpleName
            } finally {
                refreshSafely()
            }
        }
    }

    private fun refreshSafely() {
        try { refresh() } catch (failure: Exception) {
            lastError = "刷新未完成，原记录保留：${failure.message ?: failure.javaClass.simpleName}"
        }
    }

    /* ------------------------------------------------------------------ 记录动作 */

    /**
     * 发一条速传。**先落盘再排队**：这样即使立刻被杀进程，内容也还在，
     * 下次启动会继续发（宁可晚到，不可丢）。
     */
    fun sendText(text: String, lane: String = Note.LANE_CHAT, imageUris: List<Uri> = emptyList(), draftLocalOnly: Boolean = !settings.relayMode, category: String = "", onSaved: (Boolean) -> Unit = {}) {
        if (text.isBlank() && imageUris.isEmpty()) return
        val privateDraft = draftLocalOnly
        io.execute {
            var saved = false
            try {
                val note = Note.newDraft(text, lane, settings.deviceId, category = category).copy(localOnly = privateDraft)
                var current = note

                if (imageUris.isNotEmpty()) {
                    val refs = ArrayList<ImageRef>()
                    var failedImages = 0
                    imageUris.forEachIndexed { index, uri ->
                        // 多图时用序号前缀区分（1-disp.jpg / 2-disp.jpg…），
                        // 名字在导入时就定下来，之后上传直接按名字找文件，不做二次改名
                        val prefix = if (imageUris.size == 1) "" else "${index + 1}-"
                        val imported = attachments.importImage(
                            appContext,
                            current.id,
                            uri,
                            settings.keepOriginal,
                            namePrefix = prefix,
                        )
                        if (imported == null) {
                            failedImages++
                        } else {
                            refs.addAll(imported.imageRefs)
                        }
                    }
                    if (failedImages > 0) {
                        lastError = "有 $failedImages 张图片没读出来，已跳过（其余内容照常发送）"
                    }
                    // 一张图都没成功且原本只想发图 → 不产生空记录
                    if (refs.isEmpty() && text.isBlank()) {
                        attachments.deleteNote(current.id)
                        return@execute
                    }
                    current = current.copy(images = refs, updatedAt = System.currentTimeMillis())
                }

                check(noteStore.upsert(current)) { "本地保存失败，草稿已保留" }
                queueStore.enqueue(current.id)
                saved = true
                refresh()
                statusLine = if (settings.isPaired) "正在发送…" else "已保存本地，配对后会自动发出"
                if (settings.isPaired) syncNow()
            } catch (e: Exception) {
                lastError = "保存失败：${e.message ?: e.javaClass.simpleName}"
            } finally {
                onSaved(saved)
                refresh()
            }
        }
    }

    /** 把一条速传升级成随记（留在归档里，不再是聊天记录）。 */
    fun promoteToNote(id: String) = submit {
        val note = noteStore.get(id) ?: return@submit
        val updated = note.withLane(Note.LANE_NOTE)
        noteStore.upsert(updated)
        // 已经发过的要再同步一次，电脑端才会把它移出速传视图
        if (settings.isPaired) queueStore.enqueue(id)
    }

    fun updateText(id: String, text: String) = submit {
        val note = noteStore.get(id) ?: return@submit
        noteStore.upsert(note.withText(text))
        if (settings.isPaired) queueStore.enqueue(id)
    }

    fun updateTags(id: String, tags: List<String>) = submit {
        val note = noteStore.get(id) ?: return@submit
        noteStore.upsert(note.withTags(tags))
        if (settings.isPaired && !note.isFromDesktop) queueStore.enqueue(id)
    }

    fun togglePin(id: String) = submit {
        val note = noteStore.get(id) ?: return@submit
        val updated = note.withPinned(!note.pinned)
        noteStore.upsert(updated)
        refresh()
        if (settings.isPaired && !note.isFromDesktop) {
            queueStore.enqueue(id)
            syncNow()
        }
    }

    fun toggleChecklist(id: String, lineIndex: Int) = submit {
        val note = noteStore.get(id) ?: return@submit
        val updated = note.withToggledChecklistLine(lineIndex) ?: return@submit
        noteStore.upsert(updated)
        refresh()
        if (settings.isPaired && !note.isFromDesktop) {
            queueStore.enqueue(id)
            syncNow()
        }
    }

    fun updateCategory(id: String, category: String) = submit {
        val note = noteStore.get(id) ?: return@submit
        val normalized = CategoryStore.normalizeName(category)
        if (note.category == normalized) return@submit
        val updated = note.withCategory(normalized)
        noteStore.upsert(updated)
        if (!settings.isPaired) return@submit
        if (!settings.relayMode) {
            if (note.isFromDesktop) client.updateMessageCategory(id, normalized) else queueStore.enqueue(id)
            syncNow()
        } else if (!note.isFromDesktop) {
            queueStore.enqueue(id)
            syncNow()
        }
    }

    fun addCategory(rawName: String, onDone: (String?) -> Unit = {}) = submit {
        val added = categoryStore.add(localOnly = !settings.relayMode, rawName = rawName)
        refresh()
        if (added != null && settings.isPaired) syncNow()
        onDone(added)
    }

    fun renameCategory(oldName: String, newName: String) = submit {
        val localOnly = !settings.relayMode
        val renamed = categoryStore.rename(localOnly, oldName, newName) ?: return@submit
        val affected = noteStore.renameCategory(localOnly, renamed.first, renamed.second)
        if (settings.isPaired) {
            for (id in affected) {
                val n = noteStore.get(id) ?: continue
                if (!settings.relayMode && n.isFromDesktop) client.updateMessageCategory(id, renamed.second)
                else if (!n.isFromDesktop) queueStore.enqueue(id)
            }
            syncNow()
        }
    }

    fun deleteCategory(name: String) = submit {
        val localOnly = !settings.relayMode
        val removed = categoryStore.delete(localOnly, name) ?: return@submit
        val affected = noteStore.clearCategory(localOnly, removed)
        if (settings.isPaired) {
            for (id in affected) {
                val n = noteStore.get(id) ?: continue
                if (!settings.relayMode && n.isFromDesktop) client.updateMessageCategory(id, "")
                else if (!n.isFromDesktop) queueStore.enqueue(id)
            }
            syncNow()
        }
    }

    fun reorderCategories(newOrder: List<String>) = submit {
        if (categoryStore.reorder(localOnly = !settings.relayMode, rawItems = newOrder) && settings.isPaired) syncNow()
    }

    /**
     * 删除 = 写墓碑（不物理删）。本地立刻不可见，电脑端收到墓碑后摘掉归档视图，
     * 但 outbox 里的原始字节永久保留 —— 误删可人工恢复。
     */
    fun delete(id: String) = submit {
        val note = noteStore.get(id) ?: return@submit
        // 从来没发出去过的：本地删掉、队列里撤掉就够了，不用打扰电脑端
        val neverSent = note.seq == 0L && pending.containsKey(id)
        noteStore.softDelete(id)
        attachments.deleteNote(id)
        queueStore.remove(id)
        // Remote credentials may change only this phone's messages. Removing a received
        // computer reply is local-only, so it must not create an endlessly failing upload.
        if (!neverSent && settings.isPaired && !(settings.relayMode && note.isFromDesktop)) {
            queueStore.enqueue(id) // 让服务端也写墓碑
        }
    }

    fun setReceivedImageHidden(id: String, name: String, hidden: Boolean, completed: (Boolean) -> Unit = {}) {
        io.execute {
            try {
                val note = noteStore.get(id) ?: error("图片记录不存在")
                require(note.isFromDesktop && note.images.any { it.name == name }) { "图片记录无效" }
                imageVisibility.setHidden(id, name, hidden)
                refresh()
                completed(true)
            } catch (failure: Exception) {
                lastError = failure.message ?: "图片操作失败"
                completed(false)
            }
        }
    }

    fun finalizeReceivedImageDeletion(id: String, name: String) = submit {
        val note = noteStore.get(id) ?: return@submit
        if (note.isFromDesktop && imageVisibility.isHidden(id, name) && note.images.any { it.name == name }) {
            check(attachments.deleteImage(id, name)) { "已从历史移除图片，但存储清理未完成" }
            imageRevision++
        }
    }

    fun retry(id: String) = submit {
        queueStore.retryNow(id)
        if (settings.isPaired) syncNow()
    }

    fun retryAll() = submit {
        queueStore.all().filter { it.status == QueueStore.Status.FAILED && noteStore.get(it.id)?.localOnly == !settings.relayMode }.forEach { queueStore.retryNow(it.id) }
        if (settings.isPaired) syncNow()
    }

    /* ------------------------------------------------------------------ 配对与设置 */

    /** @return 失败原因，成功返回 null */
    fun savePairingString(raw: String): String? {
        if (Settings.parseConnection(raw) == null) {
            return "配对串无法识别。局域网使用 NOTE1，远程服务器使用 NOTE2 https://… …。"
        }
        changePairing { settings.savePairingString(raw) }
        return null
    }

    fun savePairingManual(url: String, token: String): String? {
        val prefix = if (url.trim().startsWith("https://", true)) "NOTE2" else "NOTE1"
        return savePairingString("$prefix ${url.trim().trimEnd('/')} ${token.trim()}")
    }

    private fun changePairing(action: () -> Unit) = submit {
        connectionEpoch++
        desktopAck = 0L
        action()
        lastImageRepairAt = 0L
        refresh()
        if (!settings.relayMode) queueStore.all().filter { it.status == QueueStore.Status.FAILED }.forEach { queueStore.retryNow(it.id) }
        online = false
        lastIncoming = null
        lastError = ""
        pairingRevision++
        pairingMessage = "连接已切换，正在测试…"
        ensureSyncService()
        pingInternal()
        pairingMessage = if (online) "连接成功，预设已保存" else settings.lastPingError.ifBlank { statusLine }
        syncNow()
    }

    fun switchPairingPreset(id: String) = changePairing { settings.switchPreset(id) }
    fun saveCurrentPreset(name: String) = submit {
        pairingMessage = if (settings.saveCurrentPreset(name)) "预设已保存" else "请先配对，并填写预设名称"
        pairingRevision++
    }
    fun removePairingPreset(id: String) = submit {
        settings.removePreset(id)
        pairingRevision++
        pairingMessage = "预设已移除，当前连接和笔记不受影响"
    }

    fun clearPairing() = submit {
        connectionEpoch++
        desktopAck = 0L
        settings.clearPairing()
        online = false
        lastIncoming = null
        pairingRevision++
        pairingMessage = "已断开连接，已保存的预设仍可使用"
        ensureSyncService()
    }

    // UI flags change immediately; persist the latest combination off the UI thread.
    fun updateFlags(
        keepOriginal: Boolean? = null, sendOriginal: Boolean? = null,
        realtimeSync: Boolean? = null, autoCopyIncoming: Boolean? = null,
        autoSaveIncoming: Boolean? = null,
    ) {
        settings.setFlags(keepOriginal ?: settings.keepOriginal, sendOriginal ?: settings.sendOriginal,
            realtimeSync ?: settings.realtimeSync, autoCopyIncoming ?: settings.autoCopyIncoming,
            autoSaveIncoming ?: settings.autoSaveIncoming, persistNow = false)
        ensureSyncService()
        settingsIo.execute { runCatching { settings.savePendingFlags() }.onFailure { lastError = "设置保存失败：${it.message}" } }
        if (autoSaveIncoming == true) submit { migrateGalleryImages() }
        if (realtimeSync == true) syncNow()
    }

    /**
     * 让「配对 + 实时接收」与「前台服务在跑」保持一致。
     *
     * 把这个不变量集中在一处：否则每个调用点（启动、配对、改开关、回前台）都得自己记得起/停服务，
     * 漏一处就会出现「设置显示已连接，但电脑发来的内容永远不来」。
     */
    fun ensureSyncService() {
        if (settings.isPaired && settings.realtimeSync) {
            com.yuka.notes.service.SenderService.start(appContext)
        } else {
            com.yuka.notes.service.SenderService.stop(appContext)
        }
    }

    fun testConnection() = submit { pingInternal() }

    private fun publishModeIfNeeded() {
        val signal = settings.modeSignal()
        if (signal == null) { modeSyncStatus = "自动识别需要先保存同一电脑的隐私配对预设。"; return }
        if (publishedModeSequence == signal.counter) return
        val remote = settings.remoteControlConnection()
        if (remote == null) { modeSyncStatus = "尚未保存唯一的通用预设，模式只能通过直连通知电脑。"; return }
        val control = NoteClient({ remote.baseUrl }, { remote.token }, { true })
        when (val result = control.publishModeSignal(signal)) {
            is NoteClient.Result.Ok -> { publishedModeSequence = signal.counter; modeSyncStatus = "模式通知已发送，电脑会自动识别（通常约 3 秒）。" }
            is NoteClient.Result.Unauthorized -> modeSyncStatus = result.message
            is NoteClient.Result.BadAddress -> modeSyncStatus = result.message
            is NoteClient.Result.Retryable -> modeSyncStatus = "模式通知等待重连；隐私内容仍只走直连。"
        }
    }

    private fun pingInternal() {
        publishModeIfNeeded()
        when (val res = client.ping()) {
            is NoteClient.Result.Ok -> {
                online = true
                settings.recordPing(true)
                if (!settings.relayMode) modeSyncStatus = "电脑已确认隐私模式；云端仅同步模式状态，不上传内容。"
                statusLine = if (settings.relayMode) "已连接远程转发服务器（${settings.baseUrl}）" else "已连接电脑端（${settings.baseUrl}）"
            }
            is NoteClient.Result.Unauthorized -> {
                online = false
                settings.recordPing(false, res.message)
                statusLine = res.message
                lastError = res.message
            }
            is NoteClient.Result.BadAddress -> {
                online = false
                settings.recordPing(false, res.message)
                statusLine = res.message
                lastError = res.message
            }
            is NoteClient.Result.Retryable -> {
                online = false
                settings.recordPing(false, res.message)
                statusLine = "连不上电脑端：${res.message}"
            }
        }
    }

    /* ------------------------------------------------------------------ 同步 */

    /** 推送待发内容 + 拉取电脑端内容。可重入安全（同一时刻只跑一个）。 */
    fun syncNow() {
        if (!settings.isPaired) return
        if (!syncRunning.compareAndSet(false, true)) return
        io.execute {
            syncing = true
            try {
                publishModeIfNeeded()
                syncCategoriesInternal()
                pushPending()
                pullRemote()
                repairReceivedImages()
                migrateGalleryImages()
                statusLine = if (online) {
                    val n = notes.count { !it.isFromDesktop }
                    "已同步 · 本地 $n 条"
                } else {
                    "连不上电脑端，内容已排队"
                }
            } catch (failure: Exception) {
                lastError = "同步未完成，内容已保留：${failure.message ?: failure.javaClass.simpleName}"
                statusLine = "同步暂时失败，可重试或切换连接"
            } finally {
                syncing = false
                receivingImages = false
                syncRunning.set(false)
                refreshSafely()
            }
        }
    }

    private fun syncCategoriesInternal() {
        val localOnly = !settings.relayMode
        if (!settings.relayMode) {
            val localCatalog = categoryStore.catalog(localOnly)
            when (val res = client.syncCategories(localOnly, localCatalog)) {
                is NoteClient.Result.Ok -> {
                    if (categoryStore.mergeRemote(localOnly, res.value.updatedAt, res.value.items)) refresh()
                }
                else -> Unit
            }
        } else {
            val general = categoryStore.catalog(localOnly = false)
            if (general.updatedAt > 0L && general.updatedAt > publishedGeneralCatAt) {
                val control = CategoryStore.buildGeneralControlNote(general, settings.deviceId)
                if (client.sendMessage(control) is NoteClient.Result.Ok) publishedGeneralCatAt = general.updatedAt
            }
        }
    }

    private fun pushPending() {
        val due = queueStore.due()
        if (due.isEmpty()) return
        var anyOk = false
        for (item in due) {
            val note = noteStore.get(item.id)
            if (note == null) {
                // 内容已经不在了（本地删掉过）：把待办也撤掉，别让它永远卡在队里
                queueStore.remove(item.id)
                continue
            }
            if (note.localOnly != !settings.relayMode) continue // Each mode keeps its own pending history.
            try {
                queueStore.markSending(note.id)
                pending = pending + (note.id to item.copy(status = QueueStore.Status.SENDING))
                // 校验信息必须对应实际发送的文件。保留手机本地预览图的元数据。
                val files = if (note.isDeleted) emptyMap() else note.images.associate { ref ->
                    ref.name to (attachments.fileToSend(note.id, ref, settings.sendOriginal)
                        ?: error("附件缺失：" + ref.name))
                }
                val wireNote = if (note.isDeleted) note else note.copy(images = note.images.map { ref ->
                    val file = files.getValue(ref.name)
                    ref.copy(bytes = file.length(), sha256 = attachments.sha256Of(file) ?: error("无法读取附件"))
                })
                when (val res = client.sendMessage(wireNote)) {
                    is NoteClient.Result.Ok -> {
                        // 服务端会回分配好的 seq：立刻记到本地，不用等下一次拉取才知道水位
                        if (res.value.seq > note.seq) {
                            noteStore.upsert(note.copy(seq = res.value.seq))
                        }
                        // 图片：逐张补发（服务端按 id + 文件名落盘，重复上传是幂等的）
                        if (!note.isDeleted && note.images.isNotEmpty()) {
                            var imagesOk = true
                            for (ref in note.images) {
                                val file = files.getValue(ref.name)
                                when (val up = client.sendAttachment(note.id, ref.name, file)) {
                                    is NoteClient.Result.Ok -> Unit
                                    is NoteClient.Result.Unauthorized -> {
                                        queueStore.markFailed(note.id, up.message)
                                        return
                                    }
                                    is NoteClient.Result.BadAddress -> {
                                        queueStore.markFailed(note.id, up.message)
                                        return
                                    }
                                    is NoteClient.Result.Retryable -> {
                                        imagesOk = false
                                        queueStore.markFailed(note.id, up.message)
                                    }
                                }
                            }
                            if (!imagesOk) {
                                anyOk = true
                                continue
                            }
                        }
                        queueStore.markSent(note.id)
                        anyOk = true
                    }
                    is NoteClient.Result.Unauthorized -> {
                        online = false
                        queueStore.markFailed(note.id, res.message)
                        lastError = res.message
                        return // 令牌错：继续发只会刷一堆同样的错误
                    }
                    is NoteClient.Result.BadAddress -> {
                        online = false
                        queueStore.markFailed(note.id, res.message)
                        lastError = res.message
                        return
                    }
                    is NoteClient.Result.Retryable -> {
                        online = false
                        queueStore.markFailed(note.id, res.message)
                        return // 连不上就整批停手，等下次（避免无谓的连环超时）
                    }
                }
            } catch (e: Exception) {
                queueStore.markFailed(note.id, e.message ?: "未知错误")
                return
            }
        }
        if (anyOk) {
            online = true
            // 端点已确认收到：把「手机自己发出的内容」游标推到当前服务端水位，
            // 这样下面的拉取就不会把自己刚发的东西又拉回来（否则会自激循环）
            when (val ping = client.ping()) {
                is NoteClient.Result.Ok -> settings.setPushAckSeq(ping.value.cursor)
                else -> Unit
            }
        }
        // 已发出的条目在 markSent 时已写入月度归档，活动队列自然是短的
    }

    private fun repairReceivedImages() {
        val now = System.currentTimeMillis()
        if (now - lastImageRepairAt < 60_000) return
        lastImageRepairAt = now
        // Older versions saved metadata without downloading computer attachments.
        for (note in noteStore.visibleNotes(localOnly = !settings.relayMode)
            .filter { note -> note.isFromDesktop && note.images.any { ref -> !imageVisibility.isHidden(note.id, ref.name) && !receivedImageReady(note, ref) } }.take(20)) {
            for (ref in note.images.filterNot { imageVisibility.isHidden(note.id, it.name) }) {
                val target = attachments.fileFor(note.id, ref.name)
                if (!receivedImageReady(note, ref)) {
                    receivingImages = true
                    try {
                        if (client.receiveAttachment(note.id, ref, target) is NoteClient.Result.Ok) {
                            imageRevision++; refresh(); autoSaveReceived(note, ref)
                        }
                    } finally { receivingImages = false }
                }
            }
        }
    }

    private fun pullRemote() {
        var cursor = settings.pullCursor
        var rounds = 0
        while (rounds < 20) {
            rounds++
            val res = client.pullSince(cursor, limit = 200)
            // Ok 分支取出的是内层的 PullResult；其余分支直接结束本次拉取
            val page = when (res) {
                is NoteClient.Result.Ok -> res.value
                is NoteClient.Result.Unauthorized -> {
                    lastError = res.message
                    return
                }
                is NoteClient.Result.BadAddress -> {
                    lastError = res.message
                    return
                }
                is NoteClient.Result.Retryable -> {
                    online = false
                    return
                }
            }
            if (settings.relayMode) desktopAck = page.desktopAck
            if (page.messages.isEmpty()) {
                // Never advance a receive cursor from a global/send watermark: a concurrent
                // computer message may exist between these positions and has not been saved.
                break
            }

            val fresh = ArrayList<Note>()
            var maxSeq = cursor
            for (remote in page.messages) {
                if (remote.seq > maxSeq) maxSeq = remote.seq
                if (remote.source == Note.SOURCE_PHONE && remote.tags.contains(com.yuka.notes.core.ModeSignal.TAG)) continue
                if (remote.tags.contains(CategoryStore.CONTROL_TAG)) {
                    val parsed = CategoryStore.parseGeneralControl(remote)
                    if (parsed != null && categoryStore.mergeRemote(localOnly = false, parsed.updatedAt, parsed.items)) refresh()
                    continue
                }
                if (remote.localOnly != !settings.relayMode) continue // Never mix cloud history into the private timeline.
                // 自己发出去的内容：不当作「收到」，但若电脑端修改了分类或元数据则合并更新
                if (remote.source == Note.SOURCE_PHONE && remote.deviceId == settings.deviceId) {
                    val local = noteStore.get(remote.id)
                    if (local != null) {
                        val mergedSelf = local.mergedWith(remote)
                        if (mergedSelf != local) noteStore.upsert(mergedSelf)
                    }
                    continue
                }
                val localNote = noteStore.get(remote.id)
                val merged = if (localNote == null) remote else localNote.mergedWith(remote)
                check(noteStore.upsert(merged)) { "接收记录保存失败，稍后重试" }
                refresh()

                if (!remote.isDeleted) for (ref in remote.images.filterNot { imageVisibility.isHidden(remote.id, it.name) }) {
                    val target = attachments.fileFor(remote.id, ref.name)
                    if (!receivedImageReady(remote, ref)) {
                        receivingImages = true
                        val received = try { client.receiveAttachment(remote.id, ref, target) } finally { receivingImages = false }
                        when (received) {
                            is NoteClient.Result.Ok -> { imageRevision++; refresh(); autoSaveReceived(remote, ref) }
                            is NoteClient.Result.Unauthorized -> { lastError = received.message; return }
                            is NoteClient.Result.BadAddress -> { lastError = received.message; return }
                            is NoteClient.Result.Retryable -> {
                                lastError = received.message
                                // Metadata is already durable. Failed attachments remain
                                // visible/retryable via repairReceivedImages and manual retry;
                                // they must not starve later messages forever at cursor zero.
                                // Attachment is still pending; the durable metadata keeps its retry reference.
                            }
                        }
                    }
                }
                fresh.add(if (localNote == null) remote else localNote.mergedWith(remote))
            }
            if (fresh.isNotEmpty()) {
                noteStore.upsertAll(fresh)
                maybeAutoCopy(fresh)
            }
            settings.setPullCursor(settings.pullCursor.coerceAtLeast(maxSeq))
            cursor = settings.pullCursor
            if (page.messages.size < 200) break
        }
        if (settings.relayMode) client.acknowledgeRelay(settings.pullCursor)
    }

    /**
     * 长轮询一次（前台服务循环调用）。
     * 返回值 > 0 表示收到了新内容（用于通知），0 表示超时空转。
     */
    fun pollOnce(waitSeconds: Int = 25): Int {
        if (!settings.isPaired || receiveQueued.get() || syncRunning.get()) return 0
        val epoch = connectionEpoch
        val connection = settings.connectionSnapshot()
        val pollClient = NoteClient({ connection.baseUrl }, { connection.token }, { connection.relayMode })
        val cursor = settings.pullCursor
        val res = pollClient.pollChannel(cursor, waitSeconds)
        if (epoch != connectionEpoch) return 0 // Discard a previous preset's in-flight poll.
        return when (res) {
            is NoteClient.Result.Ok -> {
                online = true
                if (connection.relayMode) desktopAck = res.value.desktopAck
                val page = res.value.messages
                if (page.isEmpty()) {
                    // 没有新内容：只把游标推进到「我们自己发出的内容」的水位，避免自激
                    0
                } else {
                    if (!receiveQueued.compareAndSet(false, true)) return 0
                    io.execute {
                        try { if (epoch == connectionEpoch) pullRemote() }
                        catch (failure: Exception) { lastError = failure.message ?: "接收失败，稍后重试" }
                        finally { receivingImages = false; refreshSafely(); receiveQueued.set(false) }
                    }
                    // 只有电脑发来的才算「收到」。自己刚发出去的内容也会经通道回来；
                    // 若把它也算成收到，每发一次就会弹一条电脑发来的通知（内容是旧的那条）。
                    val incoming = page.filter { it.isFromDesktop && !it.isDeleted && it.localOnly == !settings.relayMode }
                    lastIncoming = incoming.maxByOrNull { it.updatedAt }
                    incoming.size
                }
            }
            is NoteClient.Result.Unauthorized -> {
                lastError = res.message
                -1
            }
            is NoteClient.Result.BadAddress -> {
                lastError = res.message
                -1
            }
            is NoteClient.Result.Retryable -> {
                online = false
                0
            }
        }
    }

    /** 电脑发来的内容：按设置自动进剪贴板，并给通知用。 */
    private fun maybeAutoCopy(fresh: List<Note>) {
        if (!settings.autoCopyIncoming) return
        val latest = fresh.filter { it.isFromDesktop && !it.isDeleted }.maxByOrNull { it.updatedAt } ?: return
        if (latest.text.isBlank()) return
        try {
            val cm = appContext.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
            cm.setPrimaryClip(ClipData.newPlainText("NoteDrop", latest.text))
            lastCopiedId = latest.id
        } catch (e: Exception) {
            // 剪贴板在某些前台状态下会被系统拒绝：不是错误，忽略
        }
    }

    /** 最近一次自动复制的 id，界面上用来显示「已复制」。 */
    var lastCopiedId by mutableStateOf("")
        private set

      /**
       * 最近一次**真正收到**的电脑消息。
       *
       * 通知必须以它为准：旧实现去本地找「最新的电脑消息」，一旦这次没有新的，
       * 就会把上一条旧消息再弹一遍。
       */
      var lastIncoming by mutableStateOf<Note?>(null)
          private set

    /* ------------------------------------------------------------------ 查询 */

    fun search(query: String, lane: String? = null, categoryFilter: String? = null): List<Note> = noteStore.search(query, lane, localOnly = !settings.relayMode, categoryFilter = categoryFilter).mapNotNull(imageVisibility::visible)

    fun stats(): NoteStore.Stats = noteStore.stats(localOnly = !settings.relayMode).copy(total = notes.size, images = notes.sumOf { it.images.size })

    fun imageSource(noteId: String, name: String): ImageSource {
        imageRevision // Invalidate the reader while unchanged source keys keep decoded previews.
        val file = attachments.fileFor(noteId, name)
        val uri = if (file.isFile) null else GallerySaver.savedUri(appContext, noteId, name)
        return ImageSource(file, uri, pending = receivingImages && !file.isFile && uri == null)
    }

    private fun receivedImageReady(note: Note, ref: ImageRef): Boolean {
        val saved = GallerySaver.savedUri(appContext, note.id, ref.name)
        return (saved != null && GallerySaver.readable(appContext, saved)) ||
            IncomingImages.valid(attachments.fileFor(note.id, ref.name), ref)
    }

    private fun autoSaveReceived(note: Note, ref: ImageRef) {
        if (!note.isFromDesktop || imageVisibility.isHidden(note.id, ref.name)) return
        val file = attachments.fileFor(note.id, ref.name)
        if (!file.isFile || (!settings.autoSaveIncoming && GallerySaver.savedUri(appContext, note.id, ref.name) == null)) return
        val key = "${note.id}/${ref.name}"
        val now = System.currentTimeMillis()
        if (now - (autoSaveAttempts[key] ?: 0) < 60_000) return
        autoSaveAttempts[key] = now
        try { GallerySaver.save(appContext, note, ref, file); imageRevision++ }
        catch (failure: Exception) { lastError = "自动存相册未完成，App 原件已保留：${failure.message}" }
    }

    private fun migrateGalleryImages() {
        // Yield between batches so a large upgrade does not starve user actions.
        val batch = noteStore.visibleNotes(localOnly = !settings.relayMode).filter { it.isFromDesktop }
            .flatMap { note -> note.images.map { note to it } }
            .filter { (note, ref) -> !imageVisibility.isHidden(note.id, ref.name) && attachments.fileFor(note.id, ref.name).isFile }
            .filter { (note, ref) -> settings.autoSaveIncoming || GallerySaver.savedUri(appContext, note.id, ref.name) != null }
            .filter { (note, ref) -> System.currentTimeMillis() - (autoSaveAttempts["${note.id}/${ref.name}"] ?: 0) >= 60_000 }
            .take(12)
        batch.forEach { (note, ref) -> autoSaveReceived(note, ref) }
        if (batch.size == 12) submit { migrateGalleryImages() }
    }

    fun saveImage(note: Note, ref: ImageRef, completed: (String) -> Unit) = submit {
        try { completed(GallerySaver.save(appContext, note, ref, attachments.fileFor(note.id, ref.name))); imageRevision++ }
        catch (failure: Exception) { completed("保存失败：${failure.message}") }
    }

    fun retryReceivedImages() { lastImageRepairAt = 0L; syncNow() }

    fun attachmentsBytes(): Long = attachmentBytesState

    fun noteCount(): Int = noteStore.size()

    /** 队列里是否还有东西没发出去（前台服务据此决定要不要继续跑）。 */
    fun hasPending(): Boolean = pending.values.any { it.status != QueueStore.Status.SENT }
}
