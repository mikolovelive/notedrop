package com.yuka.notes.data

import com.yuka.notes.core.Ids
import com.yuka.notes.core.Json
import com.yuka.notes.core.TimeFmt
import com.yuka.notes.core.currentTzOffsetMin

/**
 * 一条内容（速传或随记）。字段名与线上协议 note.wire.v1 / 磁盘格式 note.store.v1 严格一致，
 * 因为这份对象既落盘、又上传、又从电脑拉回来 —— 三处形状必须相同，否则就会出现
 * 「手机上看着对、电脑上少一个字段」这种最难查的问题。
 */
data class Note(
    val id: String,
    val createdAt: Long,
    val updatedAt: Long,
    val deletedAt: Long? = null,
    val tzOffsetMin: Int? = null,
    /** chat = 速传（对话框里的气泡）；note = 随记（留下来归档的） */
    val lane: String = LANE_CHAT,
    /** phone = 手机发出；desktop = 电脑发来 */
    val source: String = SOURCE_PHONE,
    val text: String = "",
    val category: String = "",
    val tags: List<String> = emptyList(),
    val pinned: Boolean = false,
    val images: List<ImageRef> = emptyList(),
    val deviceId: String = "",
    /** 服务端分配的单调序号（0 = 还没被服务端接收过） */
    val seq: Long = 0L,
    val localOnly: Boolean = false,
) {
    val isDeleted: Boolean get() = deletedAt != null
    val isFromDesktop: Boolean get() = source == SOURCE_DESKTOP
    val isNote: Boolean get() = lane == LANE_NOTE
    val hasImages: Boolean get() = images.isNotEmpty()
    val inlineTags: List<String> get() = extractInlineTags(text)
    val allDisplayTags: List<String>
        get() {
            val out = ArrayList<String>()
            val seen = HashSet<String>()
            for (raw in tags + inlineTags) {
                if (raw.isBlank() || raw.startsWith("_")) continue
                val key = raw.lowercase()
                if (seen.add(key)) out.add(raw)
            }
            return out
        }

    fun toJson(): Map<String, Any?> = linkedMapOf(
        "schema" to SCHEMA,
        "id" to id,
        "seq" to seq,
        "localOnly" to localOnly,
        "createdAt" to createdAt,
        "updatedAt" to updatedAt,
        "deletedAt" to deletedAt,
        "tzOffsetMin" to tzOffsetMin,
        "lane" to lane,
        "source" to source,
        "text" to text,
        "category" to category,
        "tags" to tags,
        "pinned" to pinned,
        "images" to images.map { it.toJson() },
        "deviceId" to deviceId,
        "v" to 1,
    )

    /**
     * 上传用的线上形态：**去掉 seq**。
     *
     * seq 是服务端分配的水位号，客户端不该在请求里声称它 —— 服务端会按到达顺序重新分配。
     * 本地的 seq 只用于增量游标，所以留在 [toJson]（落盘）里，不进入线上载荷。
     * 服务端对「客户端带了 seq」是容忍的（会忽略该值），这里不发只是为了语义干净。
     */
    fun toWireJson(): Map<String, Any?> {
        val out = LinkedHashMap<String, Any?>(toJson())
        out.remove("seq")
        return out
    }

    fun withText(newText: String, now: Long = System.currentTimeMillis()): Note =
        copy(text = newText, updatedAt = now, tzOffsetMin = currentTzOffsetMin())

    fun withLane(newLane: String, now: Long = System.currentTimeMillis()): Note =
        copy(lane = newLane, updatedAt = now)

    fun withCategory(newCategory: String, now: Long = System.currentTimeMillis()): Note =
        copy(category = CategoryStore.normalizeName(newCategory), updatedAt = maxOf(now, updatedAt + 1L))

    fun withTags(newTags: List<String>, now: Long = System.currentTimeMillis()): Note =
        copy(tags = newTags.distinct().filter { it.isNotBlank() }, updatedAt = now)

    fun withPinned(nextPinned: Boolean, now: Long = System.currentTimeMillis()): Note =
        copy(pinned = nextPinned, updatedAt = maxOf(now, updatedAt + 1L))

    fun withToggledChecklistLine(lineIndex: Int, now: Long = System.currentTimeMillis()): Note? {
        if (lineIndex < 0) return null
        val eol = if (text.contains("\r\n")) "\r\n" else "\n"
        val lines = text.split(Regex("\\r?\\n")).toMutableList()
        if (lineIndex >= lines.size) return null
        val m = CHECKLIST_RE.matchEntire(lines[lineIndex]) ?: return null
        val nextMark = if (m.groupValues[2] == " ") "x" else " "
        lines[lineIndex] = "${m.groupValues[1]}$nextMark${m.groupValues[3]}"
        return copy(text = lines.joinToString(eol), updatedAt = maxOf(now, updatedAt + 1L))
    }

    fun softDeleted(now: Long = System.currentTimeMillis()): Note = copy(deletedAt = now, updatedAt = now)

    /** 合并远端版本：服务端/电脑端更新（updatedAt 更大）才覆盖本地。 */
    fun mergedWith(remote: Note): Note = if (remote.updatedAt > updatedAt) {
        copy(
            updatedAt = remote.updatedAt,
            deletedAt = remote.deletedAt,
            lane = remote.lane,
            source = remote.source,
            text = remote.text,
            category = remote.category,
            tags = remote.tags,
            pinned = remote.pinned,
            images = remote.images.ifEmpty { images },
            seq = if (remote.seq > 0) remote.seq else seq,
            localOnly = localOnly || remote.localOnly,
        )
    } else {
        // 即使内容不覆盖，也要把服务端序号记下来，否则增量游标会一直把这条重复拉回
        if (remote.seq > seq || (remote.localOnly && !localOnly)) copy(seq = maxOf(seq,remote.seq), localOnly = localOnly || remote.localOnly) else this
    }

    companion object {
        const val SCHEMA = "note.store.v1"
        const val LANE_CHAT = "chat"
        const val LANE_NOTE = "note"
        const val SOURCE_PHONE = "phone"
        const val SOURCE_DESKTOP = "desktop"

        /**
         * 从 JSON 解析。**宽容**：坏字段取默认值，但 id / createdAt 缺失或非法 → null
         * （id 都没有的记录没法去重、没法同步，收下它只会制造麻烦）。
         */
        fun fromJson(value: Any?): Note? {
            val root = Json.obj(value)
            if (root.isEmpty()) return null
            val id = Json.str(root["id"])
            if (id.isBlank() || !isValidId(id)) return null
            val createdAt = Json.long(root["createdAt"], 0L)
            if (createdAt <= 0L) return null

            val laneRaw = Json.str(root["lane"]).lowercase()
            val sourceRaw = Json.str(root["source"]).lowercase()
            val deleted = Json.long(root["deletedAt"], 0L)
            val tz = root["tzOffsetMin"]
            return Note(
                id = id,
                createdAt = createdAt,
                updatedAt = Json.long(root["updatedAt"], createdAt),
                deletedAt = if (deleted > 0) deleted else null,
                tzOffsetMin = if (tz == null) null else Json.int(tz, 0),
                lane = if (laneRaw == LANE_NOTE) LANE_NOTE else LANE_CHAT,
                source = if (sourceRaw == SOURCE_DESKTOP) SOURCE_DESKTOP else SOURCE_PHONE,
                text = Json.str(root["text"]),
                category = CategoryStore.normalizeName(Json.str(root["category"])),
                tags = Json.stringList(root["tags"]),
                pinned = Json.bool(root["pinned"], false),
                images = Json.arr(root["images"]).mapNotNull { ImageRef.fromJson(it) },
                deviceId = Json.str(root["deviceId"]),
                seq = Json.long(root["seq"], 0L),
                localOnly = Json.bool(root["localOnly"], false),
            )
        }

        private val CHECKLIST_RE = Regex("^(\\s*[-*]\\s+\\[)([ xX])(\\]\\s+.*)$")
        private val INLINE_TAG_RE = Regex("(^|[\\s,，。；;：:(\\[（【])#([\\p{L}\\p{N}_][\\p{L}\\p{N}_/\\-]{0,31})")
        private val HEX_COLOR_RE = Regex("^(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$")

        fun extractInlineTags(text: String): List<String> {
            if (!text.contains('#')) return emptyList()
            val out = ArrayList<String>()
            val seen = HashSet<String>()
            for (m in INLINE_TAG_RE.findAll(text)) {
                val tag = m.groupValues[2].trimEnd('/')
                if (tag.isEmpty() || tag.all { it.isDigit() }) continue
                if (tag.any { it.isDigit() } && HEX_COLOR_RE.matches(tag)) continue
                val key = tag.lowercase()
                if (seen.add(key)) {
                    out.add(tag)
                    if (out.size >= 20) break
                }
            }
            return out
        }

        /** 与服务端同样的 id 约束：ASCII 字母数字、下划线、连字符，1..128 位。 */
        fun isValidId(id: String): Boolean {
            if (id.length !in 1..128) return false
            for (c in id) {
                val ok = (c in 'a'..'z') || (c in 'A'..'Z') || (c in '0'..'9') || c == '_' || c == '-'
                if (!ok) return false
            }
            return true
        }

        fun newDraft(text: String, lane: String = LANE_CHAT, deviceId: String = "", category: String = ""): Note {
            val now = System.currentTimeMillis()
            return Note(
                id = Ids.newMessageId(now),
                createdAt = now,
                updatedAt = now,
                tzOffsetMin = currentTzOffsetMin(),
                lane = lane,
                source = SOURCE_PHONE,
                text = text,
                category = CategoryStore.normalizeName(category),
                deviceId = deviceId,
            )
        }
    }
}

/** 一张图片的引用。真身在 filesDir/attachments/<noteId>/<name>。 */
data class ImageRef(
    val name: String,
    val w: Int? = null,
    val h: Int? = null,
    val bytes: Long? = null,
    val sha256: String? = null,
) {
    fun toJson(): Map<String, Any?> = linkedMapOf(
        "name" to name,
        "w" to w,
        "h" to h,
        "bytes" to bytes,
        "sha256" to sha256,
    )

    companion object {
        private val NAME_RE = Regex("^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$")

        fun fromJson(value: Any?): ImageRef? {
            val root = Json.obj(value)
            val name = Json.str(root["name"])
            if (!NAME_RE.matches(name)) return null
            val bytes = root["bytes"]
            return ImageRef(
                name = name,
                w = root["w"]?.let { Json.int(it, 0) }?.takeIf { it > 0 },
                h = root["h"]?.let { Json.int(it, 0) }?.takeIf { it > 0 },
                bytes = if (bytes == null) null else Json.long(bytes, 0L).takeIf { it > 0 },
                sha256 = Json.strOrNull(root["sha256"]),
            )
        }
    }
}

/** 便于界面显示的统一「这一条是什么时候」的短标签。 */
fun Note.displayTime(): String = TimeFmt.relative(updatedAt)
