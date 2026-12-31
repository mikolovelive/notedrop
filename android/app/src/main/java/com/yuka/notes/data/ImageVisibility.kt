package com.yuka.notes.data

import com.yuka.notes.core.AtomicFile
import com.yuka.notes.core.Json
import java.io.File

/** Local presentation choices never alter the sender's message or attachment list. */
class ImageVisibility(private val file: File) {
    private var writable = false
    private var hidden: Map<String, Set<String>> = emptyMap()
    fun load() {
        if (!file.exists()) { writable = true; return }
        val raw = AtomicFile.readTextOrNull(file) ?: error("无法读取图片操作记录，原文件已保留")
        val parsed = Json.parse(raw)
        require(parsed is Map<*, *>) { "图片操作记录损坏，原文件已保留" }
        val root = Json.obj(parsed)
        require(root["schema"] == "note.image-visibility.v1") { "图片操作记录版本无效" }
        val entries = root["hidden"]
        require(entries is Map<*, *>) { "图片操作记录损坏" }
        hidden = Json.obj(entries).mapValues { (_, names) ->
            require(names is List<*> && names.all { it is String })
            Json.stringList(names).toSet()
        }
        writable = true
    }
    @Synchronized fun isHidden(id: String, name: String): Boolean = hidden[id]?.contains(name) == true
    @Synchronized fun setHidden(id: String, name: String, hide: Boolean) {
        check(writable) { "图片操作记录未能载入，已保留原文件，请重启后重试" }
        val names = if (hide) hidden[id].orEmpty() + name else hidden[id].orEmpty() - name
        val next = if (names.isEmpty()) hidden - id else hidden + (id to names)
        check(AtomicFile.writeText(file, Json.write(mapOf("schema" to "note.image-visibility.v1",
            "hidden" to next.mapValues { it.value.sorted() }))) != null) { "图片操作保存失败，请重试" }
        hidden = next
    }
    @Synchronized fun visible(note: Note): Note? {
        val images = note.images.filterNot { isHidden(note.id, it.name) }
        if (note.images.isNotEmpty() && images.isEmpty() && note.text.isBlank()) return null
        return if (images.size == note.images.size) note else note.copy(images = images)
    }
}
