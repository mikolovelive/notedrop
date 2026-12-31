package com.yuka.notes.data

import com.yuka.notes.core.AtomicFile
import com.yuka.notes.core.Json
import com.yuka.notes.core.TimeFmt
import java.io.File

/**
 * 本地笔记仓 —— NDJSON 按月分片 + 内存索引。
 *
 * 为什么不用 Room/SQLite：本机 Maven 不通，装不上 Room；而且这个数据量级（个人笔记，几千到几万条，
 * 每条几百字节字节）用「按月 NDJSON + 内存索引」完全够，还额外得到三个好处：
 *   1. 每一行都是一条完整记录，坏一行只丢一行，不会「数据库损坏全没了」；
 *   2. 文件就是纯文本，用 adb / 电脑上直接看、直接 grep，排错和抢救都简单；
 *   3. 纯 JVM 可测（不依赖 Android 框架），等价性校验能干到存储层。
 *
 * 落盘铁律：写文件一律走 AtomicFile（tmp → rename，绝不预删原档）。
 * 读文件一律宽容：坏行跳过并计数，**绝不因为一行坏了就清空/覆盖整个文件**。
 */
class NoteStore(private val root: File) {

    private val notesDir = File(root, "notes")
    private val index = LinkedHashMap<String, Note>()
    private val textLower = HashMap<String, String>()
    private val dirtyMonths = LinkedHashSet<String>()
    /** 上次负载时跳过的坏行数，界面上如实显示（不假装一切正常） */
    var badLineCount: Int = 0
        private set

    fun load(): Int {
        index.clear()
        textLower.clear()
        dirtyMonths.clear()
        badLineCount = 0
        if (!notesDir.exists() && !notesDir.mkdirs()) return 0

        val legacy = if (File(notesDir, "mode-storage-v1").isFile) emptyList() else
            notesDir.listFiles { f -> f.isFile && f.name.endsWith(".ndjson") }?.toList().orEmpty()
        val files = legacy + listOf("general", "private").flatMap { mode ->
            File(notesDir, mode).listFiles { f -> f.isFile && f.name.endsWith(".ndjson") }?.toList().orEmpty()
        }
        for (file in files.sortedBy { it.name }) {
            val (notes, bad) = AtomicFile.readLinesTolerant(file) { line -> Note.fromJson(Json.parse(line)) }
            badLineCount += bad
            for (n in notes) putInMemory(n)
        }
        return index.size
    }

    private fun putInMemory(note: Note) {
        val previous = index[note.id]
        val selected = if (previous != null && previous.updatedAt > note.updatedAt) previous else note
        val safe = selected.copy(localOnly = selected.localOnly || previous?.localOnly == true)
        index[note.id] = safe
        textLower[note.id] = safe.text.lowercase()
    }

    fun all(): List<Note> = index.values.toList()

    fun get(id: String): Note? = index[id]

    fun size(): Int = index.size

    /** True means durably saved, including identical replay; failed writes remain dirty for retry. */
    fun upsert(note: Note): Boolean {
        val existing = index[note.id]
        if (existing != null && existing == note) {
            val month = TimeFmt.monthKey(note.updatedAt)
            return month !in dirtyMonths || persistMonthKey(month)
        }
        putInMemory(note)
        return persistMonth(note.updatedAt)
    }

    /** 批量 upsert（拉取远端时用），只重写涉及到的月份文件。 */
    fun upsertAll(notes: List<Note>): Int {
        var changed = 0
        val months = LinkedHashSet<String>()
        for (n in notes) {
            val existing = index[n.id]
            if (existing == n) {
                val month = TimeFmt.monthKey(n.updatedAt)
                if (month in dirtyMonths) months.add(month)
                continue
            }
            putInMemory(n)
            months.add(TimeFmt.monthKey(n.updatedAt))
            changed++
        }
        months.forEach { persistMonthKey(it) }
        return changed
    }

    fun softDelete(id: String): Note? {
        val note = index[id] ?: return null
        val deleted = note.softDeleted()
        putInMemory(deleted)
        persistMonth(deleted.updatedAt)
        return deleted
    }

    private fun persistMonth(ms: Long): Boolean = persistMonthKey(TimeFmt.monthKey(ms))

    private fun persistMonthKey(month: String): Boolean {
        dirtyMonths.add(month)
        for (privateMode in listOf(false, true)) {
            val mode = if (privateMode) "private" else "general"
            val file = File(notesDir, "$mode/$month.ndjson")
            val records = index.values.filter { TimeFmt.monthKey(it.updatedAt) == month && it.localOnly == privateMode }
            if (records.isEmpty() && !file.exists()) continue
            val text = records.sortedBy { it.id }.joinToString("") { Json.write(it.toJson()) + "\n" }
            if (AtomicFile.writeText(file, text) == null) return false
        }
        dirtyMonths.remove(month)
        return true
    }

    /** Keep the mixed legacy files as a recovery copy; commit only after every split shard is saved. */
    fun migrateModeStorage(): Boolean {
        val marker = File(notesDir, "mode-storage-v1")
        if (marker.isFile) return true
        if (badLineCount > 0) return false
        for (month in index.values.map { TimeFmt.monthKey(it.updatedAt) }.distinct()) {
            if (!persistMonthKey(month)) return false
        }
        return AtomicFile.writeText(marker, "1\n") != null
    }

    /** 批量重命名某模式下可见记录的分类，返回受影响的 noteId 列表。 */
    fun renameCategory(localOnly: Boolean, oldName: String, newName: String, now: Long = System.currentTimeMillis()): List<String> {
        val from = CategoryStore.normalizeName(oldName)
        val to = CategoryStore.normalizeName(newName)
        if (from.isEmpty() || to.isEmpty() || from == to) return emptyList()
        val updated = index.values
            .filter { !it.isDeleted && it.localOnly == localOnly && it.category == from }
            .map { it.withCategory(to, now) }
        if (updated.isNotEmpty()) upsertAll(updated)
        return updated.map { it.id }
    }

    /** 删除分类时，将该模式下对应记录归回「未分类」（绝不删消息），返回受影响的 noteId 列表。 */
    fun clearCategory(localOnly: Boolean, name: String, now: Long = System.currentTimeMillis()): List<String> {
        val target = CategoryStore.normalizeName(name)
        if (target.isEmpty()) return emptyList()
        val updated = index.values
            .filter { !it.isDeleted && it.localOnly == localOnly && it.category == target }
            .map { it.withCategory("", now) }
        if (updated.isNotEmpty()) upsertAll(updated)
        return updated.map { it.id }
    }

    /* ------------------------------------------------------------------ 查询 */

    /** 时间倒序的全部内容（界面主列表）。categoryFilter: null=全部, ""=未分类, 非空=指定分类。 */
    fun visibleNotes(lane: String? = null, localOnly: Boolean? = null, categoryFilter: String? = null): List<Note> {
        val out = ArrayList<Note>(index.size)
        for (n in index.values) {
            if (n.isDeleted) continue
            if (localOnly != null && n.localOnly != localOnly) continue
            if (lane != null && n.lane != lane) continue
            if (categoryFilter != null && n.category != categoryFilter) continue
            out.add(n)
        }
        out.sortWith(compareByDescending<Note> { it.updatedAt }.thenByDescending { it.createdAt })
        return out
    }

    /**
     * 全文搜索：中文用子串匹配，ASCII 不区分大小写。
     *
     * 直接线性扫内存里的 lower-case 副本就够快（5 万条 × 平均 200 字 ≈ 千万字符比较，
     * 手机上也在一两百毫秒内），换来的是「不需要分词、不需要索引、绝不会有索引与正文不一致」。
     */
    fun search(query: String, lane: String? = null, limit: Int = 500, localOnly: Boolean? = null, categoryFilter: String? = null): List<Note> {
        val terms = query.trim().lowercase().split(' ', '\n', '\t').filter { it.isNotEmpty() }
        val pool = visibleNotes(lane, localOnly, categoryFilter)
        if (terms.isEmpty()) return pool.take(limit)
        val out = ArrayList<Note>()
        for (n in pool) {
            val hay = (textLower[n.id] ?: n.text.lowercase()) + " " + n.category.lowercase()
            var hit = true
            for (t in terms) {
                if (!hay.contains(t)) {
                    hit = false
                    break
                }
            }
            if (hit) {
                out.add(n)
                if (out.size >= limit) break
            }
        }
        return out
    }

    fun allTags(): List<String> {
        val set = LinkedHashSet<String>()
        for (n in index.values) {
            if (n.isDeleted) continue
            set.addAll(n.tags)
        }
        return set.sorted()
    }

    /** 当前已知的最大服务端序号 —— 增量拉取的游标。 */
    fun maxSeq(): Long {
        var max = 0L
        for (n in index.values) if (n.seq > max) max = n.seq
        return max
    }

    fun stats(localOnly: Boolean? = null): Stats {
        var total = 0
        var today = 0
        var deleted = 0
        var images = 0
        val dayStart = todayStart()
        for (n in index.values) {
            if (localOnly != null && n.localOnly != localOnly) continue
            if (n.isDeleted) {
                deleted++
                continue
            }
            total++
            if (n.createdAt >= dayStart) today++
            images += n.images.size
        }
        return Stats(total, today, deleted, images)
    }

    data class Stats(val total: Int, val today: Int, val deleted: Int, val images: Int)

    private fun todayStart(): Long {
        val cal = java.util.Calendar.getInstance()
        cal.set(java.util.Calendar.HOUR_OF_DAY, 0)
        cal.set(java.util.Calendar.MINUTE, 0)
        cal.set(java.util.Calendar.SECOND, 0)
        cal.set(java.util.Calendar.MILLISECOND, 0)
        return cal.timeInMillis
    }
}
