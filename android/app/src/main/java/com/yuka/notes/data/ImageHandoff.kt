package com.yuka.notes.data

import java.io.File
import java.io.InputStream
import java.security.MessageDigest

/** The private original may be removed only after the durable gallery copy is verified. */
object ImageHandoff {
    fun matches(input: InputStream, ref: ImageRef): Boolean {
        val hash = MessageDigest.getInstance("SHA-256")
        val buffer = ByteArray(64 * 1024)
        var size = 0L
        while (true) {
            val count = input.read(buffer)
            if (count < 0) break
            size += count
            if (size > IncomingImages.MAX_BYTES) return false
            hash.update(buffer, 0, count)
        }
        return size > 0 && (ref.bytes == null || size == ref.bytes) &&
            (ref.sha256 == null || hash.digest().joinToString("") { "%02x".format(it) }.equals(ref.sha256, true))
    }
    fun releasePrivateCopy(file: File, ref: ImageRef, gallery: () -> InputStream?): Boolean = runCatching {
        val verified = gallery()?.use { matches(it, ref) } == true
        verified && (!file.exists() || (file.isFile && file.delete()))
    }.getOrDefault(false)
}
