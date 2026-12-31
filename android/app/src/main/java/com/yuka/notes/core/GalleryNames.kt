package com.yuka.notes.core

import java.security.MessageDigest
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

object GalleryNames {
    fun key(noteId: String, imageName: String): String = MessageDigest.getInstance("SHA-256")
        .digest((noteId + "\n" + imageName).toByteArray(Charsets.UTF_8)).joinToString("") { "%02x".format(it) }
    fun fileName(noteId: String, createdAt: Long, imageName: String, extension: String): String {
        val ext = extension.lowercase(Locale.ROOT).let { if (it == "jpeg") "jpg" else it }
        require(ext in setOf("jpg", "png", "webp", "gif", "bmp", "heic", "heif", "avif"))
        val date = SimpleDateFormat("yyyyMMdd_HHmmss", Locale.ROOT).format(Date(createdAt))
        return "NoteDrop_${date}_${key(noteId, imageName).take(12)}.$ext"
    }
}
