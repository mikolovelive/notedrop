package com.yuka.notes.data

import com.yuka.notes.core.AtomicFile
import com.yuka.notes.core.Json
import java.io.File

/**
 * 双模式独立分类目录（private / general 严格隔离）。
 *
 * 落盘：
 *   filesDir/categories-private.json
 *   filesDir/categories-general.json
 *
 * 铁律：
 *  - 首次使用且文件不存在时，自动提供默认 4 预设（日常、灵感、工作、收藏）；
 *  - 一旦用户主动删空并落盘，文件存在即尊重空列表，不再塞回预设；
 *  - private 分类目录仅走直连同步，严禁生成公网中转控制帧。
 */
class CategoryStore(private val root: File) {

    data class Catalog(
        val mode: String,
        val updatedAt: Long,
        val items: List<String>,
    ) {
        fun toJson(): Map<String, Any?> = linkedMapOf(
            "schema" to SCHEMA,
            "mode" to mode,
            "updatedAt" to updatedAt,
            "items" to items,
        )
    }

    private var privateCatalog: Catalog = Catalog(MODE_PRIVATE, 0L, DEFAULT_CATEGORIES)
    private var generalCatalog: Catalog = Catalog(MODE_GENERAL, 0L, DEFAULT_CATEGORIES)

    fun load() {
        privateCatalog = loadMode(MODE_PRIVATE)
        generalCatalog = loadMode(MODE_GENERAL)
    }

    fun catalog(localOnly: Boolean): Catalog = if (localOnly) privateCatalog else generalCatalog

    fun list(localOnly: Boolean): List<String> = catalog(localOnly).items

    fun add(localOnly: Boolean, rawName: String, now: Long = System.currentTimeMillis()): String? {
        val name = normalizeName(rawName)
        if (name.isEmpty()) return null
        val cur = catalog(localOnly)
        if (name in cur.items || cur.items.size >= MAX_COUNT) return null
        val next = cur.copy(
            updatedAt = maxOf(now, cur.updatedAt + 1L),
            items = cur.items + name,
        )
        save(localOnly, next)
        return name
    }

    fun rename(localOnly: Boolean, rawOld: String, rawNew: String, now: Long = System.currentTimeMillis()): Pair<String, String>? {
        val oldName = normalizeName(rawOld)
        val newName = normalizeName(rawNew)
        if (oldName.isEmpty() || newName.isEmpty() || oldName == newName) return null
        val cur = catalog(localOnly)
        val idx = cur.items.indexOf(oldName)
        if (idx < 0 || newName in cur.items) return null
        val mutable = cur.items.toMutableList()
        mutable[idx] = newName
        val next = cur.copy(
            updatedAt = maxOf(now, cur.updatedAt + 1L),
            items = mutable,
        )
        save(localOnly, next)
        return oldName to newName
    }

    fun delete(localOnly: Boolean, rawName: String, now: Long = System.currentTimeMillis()): String? {
        val name = normalizeName(rawName)
        if (name.isEmpty()) return null
        val cur = catalog(localOnly)
        if (name !in cur.items) return null
        val next = cur.copy(
            updatedAt = maxOf(now, cur.updatedAt + 1L),
            items = cur.items.filterNot { it == name },
        )
        save(localOnly, next)
        return name
    }

    fun reorder(localOnly: Boolean, rawItems: List<String>, now: Long = System.currentTimeMillis()): Boolean {
        val cleaned = normalizeList(rawItems)
        val cur = catalog(localOnly)
        if (cleaned == cur.items) return false
        val next = cur.copy(
            updatedAt = maxOf(now, cur.updatedAt + 1L),
            items = cleaned,
        )
        save(localOnly, next)
        return true
    }

    /** 合并远端目录：updatedAt 更大才覆盖本地。返回是否发生更新。 */
    fun mergeRemote(localOnly: Boolean, remoteUpdatedAt: Long, remoteItems: List<String>): Boolean {
        val cur = catalog(localOnly)
        if (remoteUpdatedAt <= cur.updatedAt) return false
        val next = Catalog(
            mode = if (localOnly) MODE_PRIVATE else MODE_GENERAL,
            updatedAt = remoteUpdatedAt,
            items = normalizeList(remoteItems),
        )
        save(localOnly, next)
        return true
    }

    private fun fileFor(mode: String): File = File(root, "categories-$mode.json")

    private fun loadMode(mode: String): Catalog {
        val file = fileFor(mode)
        if (!file.isFile) return Catalog(mode, 0L, DEFAULT_CATEGORIES)
        val raw = runCatching { Json.obj(Json.parse(file.readText(Charsets.UTF_8))) }.getOrNull()
        if (raw.isNullOrEmpty() || raw["items"] == null) {
            return Catalog(mode, 0L, DEFAULT_CATEGORIES)
        }
        val updatedAt = Json.long(raw["updatedAt"], 0L).coerceAtLeast(0L)
        val items = normalizeList(Json.stringList(raw["items"]))
        return Catalog(mode, updatedAt, items)
    }

    private fun save(localOnly: Boolean, catalog: Catalog) {
        if (localOnly) privateCatalog = catalog else generalCatalog = catalog
        AtomicFile.writeText(fileFor(catalog.mode), Json.write(catalog.toJson()) + "\n")
    }

    companion object {
        const val SCHEMA = "note.categories.v1"
        const val CONTROL_TAG = "notedrop:categories:v1"
        const val MODE_PRIVATE = "private"
        const val MODE_GENERAL = "general"
        const val MAX_LENGTH = 24
        const val MAX_COUNT = 50
        val DEFAULT_CATEGORIES: List<String> = listOf("日常", "灵感", "工作", "收藏")

        fun normalizeName(raw: String?): String {
            if (raw == null) return ""
            val sb = StringBuilder(raw.length)
            for (c in raw) {
                if (c < ' ' || c == '\u007f') sb.append(' ') else sb.append(c)
            }
            val trimmed = sb.toString().trim()
            if (trimmed.isEmpty() || trimmed == "全部" || trimmed == "未分类" || trimmed == "__uncategorized__") {
                return ""
            }
            return if (trimmed.length > MAX_LENGTH) trimmed.substring(0, MAX_LENGTH).trim() else trimmed
        }

        fun normalizeList(rawItems: List<String>): List<String> {
            val seen = LinkedHashSet<String>()
            for (item in rawItems) {
                val cleaned = normalizeName(item)
                if (cleaned.isNotEmpty()) seen.add(cleaned)
                if (seen.size >= MAX_COUNT) break
            }
            return seen.toList()
        }

        /** 仅允许 general 模式构造公网中转控制帧；private 模式直接拒绝。 */
        fun buildGeneralControlNote(catalog: Catalog, deviceId: String): Note {
            require(catalog.mode == MODE_GENERAL) { "隐私分类目录不可通过公网中转同步" }
            val now = System.currentTimeMillis()
            return Note(
                id = "cat_${now.toString(36)}_${catalog.updatedAt.toString(36)}",
                createdAt = now,
                updatedAt = now,
                lane = Note.LANE_CHAT,
                source = Note.SOURCE_PHONE,
                text = Json.write(catalog.toJson()),
                tags = listOf(CONTROL_TAG),
                deviceId = deviceId,
                localOnly = false,
            )
        }

        fun parseGeneralControl(note: Note): Catalog? {
            if (note.localOnly || !note.tags.contains(CONTROL_TAG)) return null
            val root = runCatching { Json.obj(Json.parse(note.text)) }.getOrNull() ?: return null
            if (Json.str(root["schema"]) != SCHEMA || Json.str(root["mode"]) != MODE_GENERAL) return null
            if (root["items"] == null) return null
            val updatedAt = Json.long(root["updatedAt"], 0L).coerceAtLeast(0L)
            return Catalog(MODE_GENERAL, updatedAt, normalizeList(Json.stringList(root["items"])))
        }
    }
}
