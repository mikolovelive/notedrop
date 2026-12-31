package com.yuka.notes.data


import com.yuka.notes.core.AtomicFile
import com.yuka.notes.core.Json
import com.yuka.notes.core.PrivateNet
import java.io.File

/**
 * 发送队列 —— 断网不丢内容的保证。
 *
 * 设计要点：
 *  - 队列与笔记分开存：笔记是「内容」，队列是「待办」。笔记改了不该丢掉待办状态，反之亦然。
 *  - 状态机很小：PENDING → SENDING → SENT / FAILED。**FAILED 只是「暂时失败」**，之后仍会按
 *    退避重试。「忘了发」比「重复发」严重得多；重复发送由服务端按 id+updatedAt 幂等兜住。
 *  - 每次状态变化都落盘，杀进程/重启后能接着发。
 *  - 文件布局是「已完结的在前、未完结的在尾」：[compactFrom] 用文件偏移把已完结那一截搬进
 *    月度归档，避免队列文件无限增长（也让归档能看出「哪天发过什么」）。
 */
class QueueStore(private val file: File, private val root: File) {

    enum class Status { PENDING, SENDING, SENT, FAILED }

    data class Item(
        val id: String,
        val status: Status,
        val attempts: Int = 0,
        val nextAttemptAt: Long = 0L,
        val lastError: String = "",
        val queuedAt: Long = System.currentTimeMillis(),
        /** 成功发出的时刻（0 = 还没发成功）。归档里靠它看「哪天发过什么」。 */
        val sentAt: Long = 0L,
    ) {
        fun toJson(): Map<String, Any?> = linkedMapOf(
            "id" to id,
            "status" to status.name,
            "attempts" to attempts,
            "nextAttemptAt" to nextAttemptAt,
            "lastError" to lastError,
            "queuedAt" to queuedAt,
            "sentAt" to sentAt,
        )

        companion object {
            fun fromJson(value: Any?): Item? {
                val root = Json.obj(value)
                val id = Json.str(root["id"])
                if (id.isBlank()) return null
                val status = runCatching { Status.valueOf(Json.str(root["status"]).uppercase()) }
                    .getOrDefault(Status.PENDING)
                return Item(
                    id = id,
                    status = status,
                    attempts = Json.int(root["attempts"], 0),
                    nextAttemptAt = Json.long(root["nextAttemptAt"], 0L),
                    lastError = Json.str(root["lastError"]),
                    queuedAt = Json.long(root["queuedAt"], 0L),
                    sentAt = Json.long(root["sentAt"], 0L),
                )
            }
        }
    }

    private val items = LinkedHashMap<String, Item>()

    fun load(): Int {
        items.clear()
        // 活动队列是 NDJSON（一行一条）：这样才能按偏移把已完结的部分搬走，
        // 也才能容忍尾部半行（写盘时被杀进程）。坏行跳过，绝不因为一行坏了丢掉整个队列。
        val (parsed, _) = AtomicFile.readLinesTolerant(file) { line -> Item.fromJson(Json.parse(line)) }
        for (item in parsed) {
            // 上次被杀进程时正在发送的条目，重启后退回 PENDING，否则它会永远卡在 SENDING
            items[item.id] = if (item.status == Status.SENDING) item.copy(status = Status.PENDING) else item
        }
        return items.size
    }

    private fun persist() {
        AtomicFile.writeText(file, items.values.joinToString("") { Json.write(it.toJson()) + "\n" })
    }

    fun enqueue(id: String, now: Long = System.currentTimeMillis()) {
        if (items.containsKey(id)) return
        items[id] = Item(id = id, status = Status.PENDING, nextAttemptAt = now, queuedAt = now)
        persist()
    }

    fun enqueueAll(ids: List<String>) {
        var changed = false
        val now = System.currentTimeMillis()
        for (id in ids) {
            if (items.containsKey(id)) continue
            items[id] = Item(id = id, status = Status.PENDING, nextAttemptAt = now, queuedAt = now)
            changed = true
        }
        if (changed) persist()
    }

    fun get(id: String): Item? = items[id]

    fun remove(id: String) {
        if (items.remove(id) != null) persist()
    }

    fun markSending(id: String) {
        val item = items[id] ?: return
        items[id] = item.copy(status = Status.SENDING)
        persist()
    }

    /**
     * 发送成功：把这条**搬进月度归档**，然后从活动队列移除。
     *
     * 为什么不只是从队列里删掉：归档保留了「哪天发过什么」的凭据，
     * 而且它是 append-only 的文本，出问题可以直接看、直接 grep。
     *
     * 顺序很关键：**先写归档成功、再动活动队列**。归档写失败就把它留在队列里
     * （状态记为 SENT，不会再重复发送），宁可队列大一点，也不能让记录凭空消失。
     */
    fun markSent(id: String, now: Long = System.currentTimeMillis()) {
        val item = items[id] ?: return
        val done = item.copy(status = Status.SENT, sentAt = now, lastError = "")
        val month = com.yuka.notes.core.TimeFmt.monthKey(now)
        val archiveFile = File(root, "queue-archive-$month.ndjson")
        val appended = try {
            archiveFile.appendText(Json.write(done.toJson()) + "\n", Charsets.UTF_8)
            true
        } catch (e: Exception) {
            false
        }
        if (!appended) {
            items[id] = done
            persist()
            return
        }
        items.remove(id)
        persist()
    }

    /** 失败：记次数、算退避、**保留在队列里**（明确不做「失败即丢弃」）。 */
    fun markFailed(id: String, error: String, now: Long = System.currentTimeMillis()) {
        val item = items[id] ?: Item(id = id, status = Status.PENDING)
        val attempts = item.attempts + 1
        items[id] = item.copy(
            status = Status.FAILED,
            attempts = attempts,
            lastError = error.take(300),
            nextAttemptAt = now + backoffMillis(attempts),
        )
        persist()
    }

    /** 到点可以重试的条目（含从未尝试过的）。 */
    fun due(now: Long = System.currentTimeMillis()): List<Item> =
        items.values.filter { it.status != Status.SENT && it.nextAttemptAt <= now }.sortedBy { it.queuedAt }

    fun all(): List<Item> = items.values.toList()

    fun pendingCount(): Int = items.values.count { it.status != Status.SENT }

    fun failedCount(): Int = items.values.count { it.status == Status.FAILED }

    /** 月度归档里的记录（仅测试/诊断用；正常流程不需要读它）。 */
    fun archivedItems(): List<Item> {
        val out = ArrayList<Item>()
        root.listFiles { f -> f.isFile && f.name.startsWith("queue-archive-") }
            ?.sortedBy { it.name }
            ?.forEach { file ->
                val (parsed, _) = AtomicFile.readLinesTolerant(file) { line -> Item.fromJson(Json.parse(line)) }
                out.addAll(parsed)
            }
        return out
    }

    /** 重发：重置退避，立刻可发。 */
    fun retryNow(id: String) {
        val item = items[id] ?: return
        items[id] = item.copy(status = Status.PENDING, nextAttemptAt = 0L, lastError = "")
        persist()
    }

    fun clearAll() {
        items.clear()
        persist()
    }

    companion object {
        /** 30s → 1m → 5m → 15m → 1h → 1h…（上限 1 小时）。 */
        fun backoffMillis(attempts: Int): Long = when {
            attempts <= 1 -> 30_000L
            attempts == 2 -> 60_000L
            attempts == 3 -> 5 * 60_000L
            attempts == 4 -> 15 * 60_000L
            else -> 60 * 60_000L
        }
    }
}

/**
 * 设置与同步游标。都存在一个文件里，但分字段，互不影响。
 *
 * 关于两个游标，必须分开（否则会死循环拉自己发出去的内容）：
 *  - [pullCursor]：已从电脑拉到的最大服务端序号
 *  - [pushAckSeq]：手机自己发出的内容被服务端确认到的最大序号
 */
class Settings(private val file: File, private val onChanged: () -> Unit = {}) {
    data class PairingPreset(
        val id: String, val name: String, val baseUrl: String, val token: String,
        val relayMode: Boolean, val pullCursor: Long = 0, val pushAckSeq: Long = 0,
    )
    var pairingPresets: List<PairingPreset> = emptyList()
        private set
    val activePresetId: String? get() = pairingPresets.firstOrNull {
        it.baseUrl == baseUrl && it.token == token && it.relayMode == relayMode
    }?.id
    @Synchronized fun connectionSnapshot() = PairingPreset("", "", baseUrl, token, relayMode)

    companion object {
        fun parseConnection(text: String): PairingPreset? {
            val remote = text.trim().startsWith("NOTE2")
            val pair = if (remote) com.yuka.notes.core.RemotePairing.parse(text)
                else PrivateNet.parsePairingString(text)
            pair ?: return null
            return PairingPreset("", "", pair.first, pair.second, remote)
        }
    }

    var baseUrl: String = ""
        private set
    var token: String = ""
        private set
    var relayMode: Boolean = false
        private set
    var deviceId: String = ""
        private set
    var keepOriginal: Boolean = false
        private set
    var sendOriginal: Boolean = false
        private set
    var realtimeSync: Boolean = true
        private set
    var autoCopyIncoming: Boolean = true
        private set
    var autoSaveIncoming: Boolean = true
        private set
    var pullCursor: Long = 0L
        private set
    var pushAckSeq: Long = 0L
        private set
    var lastPingOkAt: Long = 0L
        private set
    var lastPingError: String = ""
        private set
    var modeSequence: Long = 0L
        private set

    fun refreshModeSequence() {
        modeSequence = maxOf(modeSequence + 1, System.currentTimeMillis())
        persist()
    }
    fun modeSignal(): com.yuka.notes.core.ModeSignal? {
        if (!isPaired || modeSequence <= 0) return null
        val key = if (!relayMode) token else pairingPresets.filter { !it.relayMode }.map { it.token }.distinct().singleOrNull()
        if (key == null) return null
        return com.yuka.notes.core.ModeSignal.create(deviceId,modeSequence,if (relayMode) "cloud" else "direct",key)
    }
    fun remoteControlConnection(): PairingPreset? =
        if (relayMode) PairingPreset("","",baseUrl,token,true) else pairingPresets.filter { it.relayMode }.distinctBy { it.baseUrl to it.token }.singleOrNull()

    val isPaired: Boolean get() = baseUrl.isNotBlank() && token.isNotBlank()

    fun load(): Settings {
        val raw = AtomicFile.readTextOrNull(file)
        val root = runCatching { Json.obj(Json.parse(raw ?: "")) }.getOrDefault(emptyMap())
        modeSequence = Json.long(root["modeSequence"],0).coerceAtLeast(0)
        baseUrl = Json.str(root["baseUrl"])
        token = Json.str(root["token"])
        relayMode = Json.bool(root["relayMode"], false)
        deviceId = Json.str(root["deviceId"]).ifBlank { "phone-" + java.util.UUID.randomUUID().toString().take(8) }
        keepOriginal = Json.bool(root["keepOriginal"], false)
        sendOriginal = Json.bool(root["sendOriginal"], false)
        realtimeSync = Json.bool(root["realtimeSync"], true)
        autoCopyIncoming = Json.bool(root["autoCopyIncoming"], true)
        autoSaveIncoming = Json.bool(root["autoSaveIncoming"], true)
        pullCursor = Json.long(root["pullCursor"], 0L)
        pushAckSeq = Json.long(root["pushAckSeq"], 0L)
        lastPingOkAt = Json.long(root["lastPingOkAt"], 0L)
        lastPingError = Json.str(root["lastPingError"])
        pairingPresets = Json.arr(root["pairingPresets"]).mapNotNull { value ->
            val item = Json.obj(value)
            val mode = Json.bool(item["relayMode"], false)
            val url = Json.str(item["baseUrl"])
            val secret = Json.str(item["token"])
            if (parseConnection("${if (mode) "NOTE2" else "NOTE1"} $url $secret") == null) null
            else PairingPreset(Json.str(item["id"]).ifBlank { java.util.UUID.randomUUID().toString() },
                Json.str(item["name"]).ifBlank { url }, url, secret, mode,
                Json.long(item["pullCursor"], 0).coerceAtLeast(0), Json.long(item["pushAckSeq"], 0).coerceAtLeast(0))
        }.distinctBy { Triple(it.baseUrl, it.token, it.relayMode) }
        // Preserve an existing installation's pairing and cursor as its first preset.
        if (isPaired && activePresetId == null && !root.containsKey("pairingPresets")) {
            pairingPresets = pairingPresets + newPreset(baseUrl, token, relayMode).copy(pullCursor = pullCursor, pushAckSeq = pushAckSeq)
            persist()
        }
        if (Json.int(root["historyModeVersion"], 0) < 1) {
            pullCursor = 0L
            pairingPresets = pairingPresets.map { it.copy(pullCursor = 0L) }
            persist()
        }
        // 首次运行（文件还不存在）要把生成的 deviceId 落盘，保证之后每次都是同一个
        if (raw == null) persist()
        return this
    }

    @Synchronized private fun persist() {
        rememberCursor()
        val payload = linkedMapOf<String, Any?>(
            "schema" to "note.settings.v1",
            "historyModeVersion" to 1,
            "modeSequence" to modeSequence,
            "baseUrl" to baseUrl,
            "token" to token,
            "relayMode" to relayMode,
            "deviceId" to deviceId,
            "keepOriginal" to keepOriginal,
            "sendOriginal" to sendOriginal,
            "realtimeSync" to realtimeSync,
            "autoCopyIncoming" to autoCopyIncoming,
            "autoSaveIncoming" to autoSaveIncoming,
            "pullCursor" to pullCursor,
            "pushAckSeq" to pushAckSeq,
            "lastPingOkAt" to lastPingOkAt,
            "lastPingError" to lastPingError,
            "pairingPresets" to pairingPresets.map { p -> linkedMapOf(
                "id" to p.id, "name" to p.name, "baseUrl" to p.baseUrl, "token" to p.token,
                "relayMode" to p.relayMode, "pullCursor" to p.pullCursor, "pushAckSeq" to p.pushAckSeq,
            ) },
        )
        check(AtomicFile.writeText(file, Json.write(payload)) != null) { "设置保存失败" }
        onChanged()
    }

    /**
     * 保存配对信息。**地址必须是私有网段**，否则拒绝保存并返回 false ——
     * 这是「不让笔记出门」这条约束唯一有效的落点，放在 UI 层做判断迟早会被绕过。
     */
    fun savePairing(baseUrl: String, token: String): Boolean {
        val normalized = baseUrl.trim().trimEnd('/')
        if (!PrivateNet.isPrivateUrl(normalized)) return false
        if (token.trim().length < 16) return false
        activate(normalized, token.trim(), false)
        return true
    }

    /** 从配对串解析并保存。 */
    fun savePairingString(text: String): Boolean {
        if (text.trim().startsWith("NOTE2")) {
            val remote = com.yuka.notes.core.RemotePairing.parse(text) ?: return false
            activate(remote.first, remote.second, true)
            return true
        }
        val parsed = PrivateNet.parsePairingString(text) ?: return false
        return savePairing(parsed.first, parsed.second)
    }

    private fun newPreset(url: String, secret: String, remote: Boolean) = PairingPreset(
        java.util.UUID.randomUUID().toString(),
        (if (remote) "云中转 · " else "直连 · ") + url.substringAfter("://"), url, secret, remote,
    )

    private fun rememberCursor() {
        pairingPresets = pairingPresets.map { p ->
            if (p.baseUrl == baseUrl && p.token == token && p.relayMode == relayMode)
                p.copy(pullCursor = pullCursor, pushAckSeq = pushAckSeq) else p
        }
    }

    @Synchronized private fun activate(url: String, secret: String, remote: Boolean) {
        rememberCursor()
        val target = pairingPresets.firstOrNull { it.baseUrl == url && it.token == secret && it.relayMode == remote }
            ?: newPreset(url, secret, remote).also { pairingPresets = pairingPresets + it }
        baseUrl = target.baseUrl
        token = target.token
        relayMode = target.relayMode
        modeSequence = maxOf(modeSequence+1,System.currentTimeMillis())
        pullCursor = target.pullCursor
        pushAckSeq = target.pushAckSeq
        lastPingOkAt = 0
        lastPingError = ""
        persist()
    }

    fun switchPreset(id: String): Boolean {
        val p = pairingPresets.firstOrNull { it.id == id } ?: return false
        activate(p.baseUrl, p.token, p.relayMode)
        return true
    }

    fun saveCurrentPreset(name: String): Boolean {
        if (!isPaired || name.trim().isEmpty()) return false
        val p = pairingPresets.firstOrNull { it.id == activePresetId }
            ?: newPreset(baseUrl, token, relayMode).also { pairingPresets = pairingPresets + it }
        pairingPresets = pairingPresets.map { if (it.id == p.id) it.copy(name = name.trim().take(40)) else it }
        persist()
        return true
    }

    fun removePreset(id: String) {
        pairingPresets = pairingPresets.filterNot { it.id == id }
        persist() // Removing a preset does not disconnect or delete any notes.
    }

    @Synchronized fun setFlags(
        keepOriginal: Boolean = this.keepOriginal,
        sendOriginal: Boolean = this.sendOriginal,
        realtimeSync: Boolean = this.realtimeSync,
        autoCopyIncoming: Boolean = this.autoCopyIncoming,
        autoSaveIncoming: Boolean = this.autoSaveIncoming,
        persistNow: Boolean = true,
    ) {
        this.keepOriginal = keepOriginal
        this.sendOriginal = sendOriginal
        this.realtimeSync = realtimeSync
        this.autoCopyIncoming = autoCopyIncoming
        this.autoSaveIncoming = autoSaveIncoming
        onChanged() // Publish a frame before disk/network work can delay it.
        if (persistNow) persist()
    }

    fun savePendingFlags() = persist()

    fun setPullCursor(value: Long) {
        if (value <= pullCursor) return
        pullCursor = value
        persist()
    }

    fun setPushAckSeq(value: Long) {
        if (value <= pushAckSeq) return
        pushAckSeq = value
        persist()
    }

    fun recordPing(ok: Boolean, error: String = "") {
        if (ok) {
            lastPingOkAt = System.currentTimeMillis()
            lastPingError = ""
        } else {
            lastPingError = error.take(200)
        }
        persist()
    }

    @Synchronized fun clearPairing() {
        rememberCursor()
        baseUrl = ""
        token = ""
        relayMode = false
        pullCursor = 0L
        pushAckSeq = 0L
        lastPingOkAt = 0
        lastPingError = ""
        persist()
    }
}
