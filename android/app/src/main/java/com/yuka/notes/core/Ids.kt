package com.yuka.notes.core

import java.security.SecureRandom
import java.util.concurrent.atomic.AtomicLong

/**
 * 消息 id 生成。
 *
 * 要求（来自线上协议 note.wire.v1）：客户端离线也能自己造 id，且 id **时间有序**，
 * 这样归档目录按 id 排序约等于按时间排序，人也看得懂。
 *
 * 形状：`m_` + base32(毫秒时间戳, 固定 10 位) + `_` + base32(计数, 4 位) + 6 位随机
 *   - 固定长度前缀保证「字典序 == 时间序」
 *   - 计数 + 随机避免同一毫秒内碰撞（真碰了也不致命：服务端按 id+updatedAt 幂等）
 */
object Ids {

    private const val ALPHABET = "0123456789abcdefghjkmnpqrstvwxyz" // 去掉 i/l/o/u，避免和数字混淆
    private val random = SecureRandom()
    private val counter = AtomicLong(0)

    fun newMessageId(now: Long = System.currentTimeMillis()): String = buildString(24) {
        append("m_")
        append(fixedBase32(now, 10))
        append('_')
        append(fixedBase32(counter.incrementAndGet() and 0xFFFFFL, 4))
        append(fixedBase32(random.nextInt(1 shl 30).toLong(), 6))
    }

    /** 给「电脑端消息的本地镜像」造 id 用的通用形式。 */
    fun newLocalId(prefix: String = "m", now: Long = System.currentTimeMillis()): String =
        prefix + "_" + fixedBase32(now, 10) + "_" + fixedBase32(counter.incrementAndGet() and 0x7FFFL, 3)

    /**
     * 把 value 用 base32 编成**固定宽度**（左补 0）。
     *
     * 注意这里必须从右往左填：低位在右、高位在左。先按低位顺序 append 再 reverse 会把
     * 时间戳的位序彻底打乱，那样 id 就不再时间有序了。
     */
    fun fixedBase32(value: Long, width: Int): String {
        val chars = CharArray(width)
        var v = value
        for (pos in width - 1 downTo 0) {
            chars[pos] = ALPHABET[(v and 31L).toInt()]
            v = v ushr 5
        }
        return String(chars)
    }

    /** 从 id 里还原时间戳（造出来就是为了能还原，排错时很有用）。 */
    fun timestampOf(id: String): Long? {
        if (id.length < 12 || !id.startsWith("m_")) return null
        val body = id.substring(2, 12)
        var v = 0L
        for (c in body) {
            val idx = ALPHABET.indexOf(c)
            if (idx < 0) return null
            v = (v shl 5) or idx.toLong()
        }
        return v
    }
}
