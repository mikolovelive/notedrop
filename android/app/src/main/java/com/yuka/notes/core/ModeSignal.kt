package com.yuka.notes.core

import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec

data class ModeSignal(val deviceId: String, val counter: Long, val mode: String, val signature: String) {
    fun toJson(): Map<String, Any?> = linkedMapOf("schema" to "note.mode.v1", "deviceId" to deviceId,
        "counter" to counter, "mode" to mode, "signature" to signature)
    fun toMessage(): Map<String, Any?> = linkedMapOf(
        "schema" to "note.store.v1", "id" to "m_mode_${deviceId.take(64)}_${counter.toString(36)}",
        "createdAt" to counter, "updatedAt" to counter, "source" to "phone", "lane" to "chat",
        "deviceId" to deviceId, "text" to Json.write(toJson()), "images" to emptyList<Any>(),
        "tags" to listOf(TAG), "v" to 1,
    )
    companion object {
        const val TAG = "notedrop:mode:v1"
        fun create(deviceId: String, counter: Long, mode: String, key: String): ModeSignal {
            require(Regex("^[-A-Za-z0-9_]{1,128}$").matches(deviceId) && counter > 0 && counter <= 9_007_199_254_740_991L)
            require(mode == "direct" || mode == "cloud")
            val mac = Mac.getInstance("HmacSHA256")
            mac.init(SecretKeySpec(key.toByteArray(Charsets.UTF_8), "HmacSHA256"))
            val signature = mac.doFinal("notedrop-mode-v1\n$deviceId\n$counter\n$mode".toByteArray(Charsets.UTF_8))
                .joinToString("") { "%02x".format(it) }
            return ModeSignal(deviceId, counter, mode, signature)
        }
    }
}
