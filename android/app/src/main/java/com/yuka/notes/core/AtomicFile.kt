package com.yuka.notes.core

import java.io.File

/**
 * 原子写文件 —— 本项目所有落盘都必须走这里。
 *
 * 铁律（与工作区 native-app 的 HubPrefs / GameSaveFile 同源，踩过坑才写下来）：
 *  1. **绝不预先删除原文件**。`rename(2)` 在 Android/Linux 上本就原子覆盖目标；
 *     一旦「先删成功、后 rename 失败」，就会出现旧内容没了、新内容没建、调用方以为成功。
 *  2. 先写 `*.tmp`，再 rename；rename 失败才降级为 copy + 删 tmp，并**如实返回成败**。
 *  3. 读坏了要静默降级，**不动原文件、不 quarantine**：用户的笔记宁可少读一条，也不能被我们清掉。
 */
object AtomicFile {

    /** 写入结果：哪种路径成功，便于调用方记录，也便于测试覆盖降级分支。 */
    enum class Mode { RENAME, COPY }

    /**
     * 原子写文本（UTF-8）。
     * @return 成功时的写入方式；失败返回 null（调用方必须处理，不要假装成功）
     */
    fun writeText(target: File, text: String): Mode? = writeBytes(target, text.toByteArray(Charsets.UTF_8))

    /** 原子写字节（图片等二进制）。 */
    fun writeBytes(target: File, bytes: ByteArray): Mode? = try {
        val parent = target.parentFile
        if (parent != null && !parent.exists()) parent.mkdirs()
        val tmp = File(parent, target.name + ".tmp")
        tmp.writeBytes(bytes)
        if (tmp.renameTo(target)) {
            Mode.RENAME
        } else {
            // 少数机型/文件系统 rename 覆盖会失败：退化为复制，但绝不预删目标
            target.writeBytes(bytes)
            tmp.delete()
            if (target.isFile) Mode.COPY else null
        }
    } catch (e: Exception) {
        null
    }

    /**
     * 追加一行（用于 NDJSON 追加）。追加不是原子的，所以调用方在追加后应能容忍尾部半行：
     * [readLinesTolerant] 会跳过解析失败的尾行，而不是丢掉整个文件。
     */
    fun appendLine(target: File, line: String): Boolean = try {
        val parent = target.parentFile
        if (parent != null && !parent.exists()) parent.mkdirs()
        target.appendText(line + "\n", Charsets.UTF_8)
        true
    } catch (e: Exception) {
        false
    }

    /**
     * 逐行读取并容忍坏行：
     *  - 解析交给 [mapper]，抛异常的行被跳过并计数；
     *  - 文件不存在返回空列表 + 0；
     *  - **任何情况下都不修改文件**。
     */
    fun <T> readLinesTolerant(target: File, mapper: (String) -> T?): Pair<List<T>, Int> {
        if (!target.isFile) return emptyList<T>() to 0
        val out = ArrayList<T>()
        var bad = 0
        try {
            target.forEachLine { raw ->
                val line = raw.trim()
                if (line.isEmpty()) return@forEachLine
                val mapped = try {
                    mapper(line)
                } catch (e: Exception) {
                    null
                }
                if (mapped == null) bad++ else out.add(mapped)
            }
        } catch (e: Exception) {
            // 读失败：返回已读到的部分，剩下的交给上层重试
            return out to (bad + 1)
        }
        return out to bad
    }

    /** 读文本；不存在或异常返回 null（不抛，不建文件）。 */
    fun readTextOrNull(target: File): String? = try {
        if (target.isFile) target.readText(Charsets.UTF_8) else null
    } catch (e: Exception) {
        null
    }

    /** 确保目录存在，返回是否可用。 */
    fun ensureDir(dir: File): Boolean = dir.isDirectory || dir.mkdirs() || dir.isDirectory
}

/** 毫秒 → 本地时区的偏移分钟数（东八区 = 480），随笔记一起上传，导出时据此渲染。 */
fun currentTzOffsetMin(): Int = java.util.TimeZone.getDefault().getOffset(System.currentTimeMillis()) / 60_000
