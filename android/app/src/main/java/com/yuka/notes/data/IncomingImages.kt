package com.yuka.notes.data

import com.yuka.notes.core.AtomicFile
import java.io.File
import java.security.MessageDigest

/** Validate before committing bytes or advancing the receive cursor. */
object IncomingImages {
    const val MAX_BYTES = 24 * 1024 * 1024
    fun valid(file: File, ref: ImageRef): Boolean = runCatching {
        file.isFile && file.length() in 1..MAX_BYTES.toLong() &&
            (ref.bytes == null || file.length() == ref.bytes) &&
            (ref.sha256 == null || MessageDigest.getInstance("SHA-256").digest(file.readBytes())
                .joinToString("") { "%02x".format(it) }.equals(ref.sha256, true))
    }.getOrDefault(false)

    fun save(file: File, bytes: ByteArray, ref: ImageRef): Boolean {
        if (bytes.isEmpty() || bytes.size > MAX_BYTES || (ref.bytes != null && bytes.size.toLong() != ref.bytes)) return false
        val digest = MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }
        if (ref.sha256 != null && !digest.equals(ref.sha256, true)) return false
        return AtomicFile.writeBytes(file, bytes) != null
    }
}
