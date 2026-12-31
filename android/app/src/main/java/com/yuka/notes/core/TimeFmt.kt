package com.yuka.notes.core

import java.text.SimpleDateFormat
import java.util.Calendar
import java.util.Date
import java.util.Locale
import java.util.TimeZone

/**
 * 时间格式化。
 *
 * 关键决定：**所有展示都以「本地时区」渲染，但存储永远只存 UTC 毫秒 + 当时的时区偏移**。
 * 这样跨时区/改时区都不会把历史时间改错，导出时还能还原当时的本地时间。
 */
object TimeFmt {

    private fun fmt(pattern: String, tz: TimeZone = TimeZone.getDefault()): SimpleDateFormat =
        SimpleDateFormat(pattern, Locale.CHINA).apply { timeZone = tz }

    fun fullTime(ms: Long): String = fmt("yyyy-MM-dd HH:mm:ss").format(Date(ms))

    fun shortTime(ms: Long): String = fmt("HH:mm").format(Date(ms))

    fun dayKey(ms: Long): String = fmt("yyyy-MM-dd").format(Date(ms))

    fun monthKey(ms: Long): String = fmt("yyyy-MM").format(Date(ms))

    /** 聊天里那种「刚刚 / 3 分钟前 / 昨天 09:12 / 6月3日 09:12」。 */
    fun relative(ms: Long, now: Long = System.currentTimeMillis()): String {
        val diff = now - ms
        if (diff < 0) return fullTime(ms)
        val sec = diff / 1000
        if (sec < 10) return "刚刚"
        if (sec < 60) return "${sec} 秒前"
        val min = sec / 60
        if (min < 60) return "${min} 分钟前"
        val hour = min / 60
        if (isSameDay(ms, now)) return shortTime(ms)
        if (hour < 48 && isYesterday(ms, now)) return "昨天 ${shortTime(ms)}"
        return fmt("M月d日 HH:mm").format(Date(ms))
    }

    fun dayLabel(ms: Long, now: Long = System.currentTimeMillis()): String = when {
        isSameDay(ms, now) -> "今天"
        isYesterday(ms, now) -> "昨天"
        else -> fmt("yyyy年M月d日").format(Date(ms))
    }

    private fun isSameDay(a: Long, b: Long): Boolean = dayKey(a) == dayKey(b)

    private fun isYesterday(target: Long, now: Long): Boolean {
        val cal = Calendar.getInstance()
        cal.timeInMillis = now
        cal.add(Calendar.DAY_OF_YEAR, -1)
        return dayKey(target) == dayKey(cal.timeInMillis)
    }

    /**
     * 按固定偏移渲染（给导出用）：东八区 480 → `2026-10-16 21:04:11 +0800`。
     * 与 PC 端 store.formatLocal 的输出格式保持一致 —— 两边不一致会让归档文件看起来「变了」。
     */
    fun formatWithOffset(ms: Long, tzOffsetMinutes: Int?): String {
        val offset = tzOffsetMinutes ?: 0
        val abs = Math.abs(offset)
        val tz = TimeZone.getTimeZone("GMT${if (offset >= 0) "+" else "-"}${pad(abs / 60)}:${pad(abs % 60)}")
        val base = fmt("yyyy-MM-dd HH:mm:ss", tz).format(Date(ms))
        val sign = if (offset >= 0) "+" else "-"
        return "$base $sign${pad(abs / 60)}${pad(abs % 60)}"
    }

    private fun pad(n: Int): String = Math.abs(n).toString().padStart(2, '0')
}

/** 字节数 → 人读字符串。 */
fun formatBytes(bytes: Long): String = when {
    bytes < 1024 -> "$bytes B"
    bytes < 1024 * 1024 -> String.format(Locale.US, "%.1f KB", bytes / 1024.0)
    bytes < 1024L * 1024 * 1024 -> String.format(Locale.US, "%.1f MB", bytes / 1024.0 / 1024)
    else -> String.format(Locale.US, "%.2f GB", bytes / 1024.0 / 1024 / 1024)
}
