package com.yuka.notes.core

/**
 * 极简 JSON 编解码（零依赖）。
 *
 * 为什么手写：本机 npm / Maven 都不通，不能引入 Gson/Moshi/kotlinx.serialization；
 * 而本项目的 JSON 形状完全由自己控制（见 docs/数据格式.md 的 note.store.v1 / note.wire.v1），
 * 手写反而更可控、更容易在纯 JVM 里测。
 *
 * 支持：object / array / string / number(Double or Long) / boolean / null。
 * 不支持：注释、NaN/Infinity、超长递归（深度上限 [MAX_DEPTH]，防坏文件把栈打爆）。
 */
object Json {

    private const val MAX_DEPTH = 64

    /* ------------------------------------------------------------------ 写 */

    fun write(value: Any?): String {
        val sb = StringBuilder(256)
        writeValue(sb, value, 0)
        return sb.toString()
    }

    private fun writeValue(sb: StringBuilder, value: Any?, depth: Int) {
        if (depth > MAX_DEPTH) throw IllegalArgumentException("json too deep")
        when (value) {
            null -> sb.append("null")
            is String -> writeString(sb, value)
            is Boolean -> sb.append(if (value) "true" else "false")
            is Int, is Long, is Short, is Byte -> sb.append(value.toString())
            is Float, is Double -> {
                val d = (value as Number).toDouble()
                if (d.isNaN() || d.isInfinite()) sb.append("null") else sb.append(d.toString())
            }
            is Map<*, *> -> {
                sb.append('{')
                var first = true
                for ((k, v) in value) {
                    if (!first) sb.append(',')
                    first = false
                    writeString(sb, k.toString())
                    sb.append(':')
                    writeValue(sb, v, depth + 1)
                }
                sb.append('}')
            }
            is Iterable<*> -> {
                sb.append('[')
                var first = true
                for (v in value) {
                    if (!first) sb.append(',')
                    first = false
                    writeValue(sb, v, depth + 1)
                }
                sb.append(']')
            }
            is Array<*> -> writeValue(sb, value.toList(), depth)
            else -> writeString(sb, value.toString())
        }
    }

    private fun writeString(sb: StringBuilder, s: String) {
        sb.append('"')
        for (c in s) {
            when (c) {
                '"' -> sb.append("\\\"")
                '\\' -> sb.append("\\\\")
                '\n' -> sb.append("\\n")
                '\r' -> sb.append("\\r")
                '\t' -> sb.append("\\t")
                '\b' -> sb.append("\\b")
                '\u000C' -> sb.append("\\f")
                else -> if (c < ' ') sb.append("\\u").append(c.code.toString(16).padStart(4, '0'))
                else sb.append(c)
            }
        }
        sb.append('"')
    }

    /* ------------------------------------------------------------------ 读 */

    fun parse(text: String): Any? = Parser(text).parseDocument()

    private class Parser(private val s: String) {
        private var i = 0

        fun parseDocument(): Any? {
            skipWs()
            val v = parseValue(0)
            skipWs()
            if (i != s.length) throw IllegalArgumentException("trailing content at $i")
            return v
        }

        private fun skipWs() {
            while (i < s.length && (s[i] == ' ' || s[i] == '\n' || s[i] == '\r' || s[i] == '\t')) i++
        }

        private fun parseValue(depth: Int): Any? {
            if (depth > MAX_DEPTH) throw IllegalArgumentException("json too deep")
            if (i >= s.length) throw IllegalArgumentException("unexpected end")
            return when (s[i]) {
                '{' -> parseObject(depth)
                '[' -> parseArray(depth)
                '"' -> parseString()
                't' -> { expect("true"); true }
                'f' -> { expect("false"); false }
                'n' -> { expect("null"); null }
                else -> parseNumber()
            }
        }

        private fun expect(word: String) {
            if (!s.startsWith(word, i)) throw IllegalArgumentException("expected $word at $i")
            i += word.length
        }

        private fun parseObject(depth: Int): Map<String, Any?> {
            i++ // {
            val out = LinkedHashMap<String, Any?>()
            skipWs()
            if (i < s.length && s[i] == '}') { i++; return out }
            while (true) {
                skipWs()
                if (i >= s.length || s[i] != '"') throw IllegalArgumentException("expected key at $i")
                val key = parseString()
                skipWs()
                if (i >= s.length || s[i] != ':') throw IllegalArgumentException("expected : at $i")
                i++
                skipWs()
                out[key] = parseValue(depth + 1)
                skipWs()
                if (i >= s.length) throw IllegalArgumentException("unexpected end in object")
                when (s[i]) {
                    ',' -> { i++ }
                    '}' -> { i++; return out }
                    else -> throw IllegalArgumentException("expected , or } at $i")
                }
            }
        }

        private fun parseArray(depth: Int): List<Any?> {
            i++ // [
            val out = ArrayList<Any?>()
            skipWs()
            if (i < s.length && s[i] == ']') { i++; return out }
            while (true) {
                skipWs()
                out.add(parseValue(depth + 1))
                skipWs()
                if (i >= s.length) throw IllegalArgumentException("unexpected end in array")
                when (s[i]) {
                    ',' -> { i++ }
                    ']' -> { i++; return out }
                    else -> throw IllegalArgumentException("expected , or ] at $i")
                }
            }
        }

        private fun parseString(): String {
            i++ // opening quote
            val sb = StringBuilder()
            while (i < s.length) {
                val c = s[i]
                when {
                    c == '"' -> { i++; return sb.toString() }
                    c == '\\' -> {
                        i++
                        if (i >= s.length) throw IllegalArgumentException("bad escape at end")
                        when (val e = s[i]) {
                            '"' -> sb.append('"')
                            '\\' -> sb.append('\\')
                            '/' -> sb.append('/')
                            'b' -> sb.append('\b')
                            'f' -> sb.append('\u000C')
                            'n' -> sb.append('\n')
                            'r' -> sb.append('\r')
                            't' -> sb.append('\t')
                            'u' -> {
                                if (i + 4 >= s.length) throw IllegalArgumentException("bad \\u at $i")
                                val hex = s.substring(i + 1, i + 5)
                                sb.append(hex.toInt(16).toChar())
                                i += 4
                            }
                            else -> throw IllegalArgumentException("bad escape \\$e at $i")
                        }
                        i++
                    }
                    else -> { sb.append(c); i++ }
                }
            }
            throw IllegalArgumentException("unterminated string")
        }

        private fun parseNumber(): Any {
            val start = i
            if (i < s.length && (s[i] == '-' || s[i] == '+')) i++
            var isDouble = false
            while (i < s.length) {
                val c = s[i]
                if (c in '0'..'9') { i++; continue }
                if (c == '.' || c == 'e' || c == 'E' || c == '-' || c == '+') { isDouble = true; i++; continue }
                break
            }
            val raw = s.substring(start, i)
            if (raw.isEmpty() || raw == "-") throw IllegalArgumentException("bad number at $start")
            return if (isDouble) raw.toDouble() else (raw.toLongOrNull() ?: raw.toDouble())
        }
    }

    /* ------------------------------------------------------------------ 取值助手
     * 一律「宽松读取」：类型不符或缺失就返回默认值，绝不抛。
     * 理由：坏字段不该让整个列表挂掉，用户看不到笔记比看到少一个字段严重得多。
     */

    @Suppress("UNCHECKED_CAST")
    fun obj(value: Any?): Map<String, Any?> =
        if (value is Map<*, *>) value as Map<String, Any?> else emptyMap()

    fun arr(value: Any?): List<Any?> = if (value is List<*>) value else emptyList()

    fun str(value: Any?): String = when (value) {
        is String -> value
        null -> ""
        else -> value.toString()
    }

    fun strOrNull(value: Any?): String? = when (value) {
        is String -> value
        null -> null
        else -> value.toString()
    }

    fun long(value: Any?, fallback: Long = 0L): Long = when (value) {
        is Long -> value
        is Int -> value.toLong()
        is Double -> value.toLong()
        is String -> value.toLongOrNull() ?: fallback
        else -> fallback
    }

    fun int(value: Any?, fallback: Int = 0): Int = when (value) {
        is Int -> value
        is Long -> value.toInt()
        is Double -> value.toInt()
        is String -> value.toIntOrNull() ?: fallback
        else -> fallback
    }

    fun bool(value: Any?, fallback: Boolean = false): Boolean = when (value) {
        is Boolean -> value
        is String -> value.equals("true", ignoreCase = true)
        else -> fallback
    }

    fun stringList(value: Any?): List<String> =
        arr(value).mapNotNull { strOrNull(it) }.filter { it.isNotEmpty() }
}
