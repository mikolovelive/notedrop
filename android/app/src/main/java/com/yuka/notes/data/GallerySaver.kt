package com.yuka.notes.data

import android.content.ContentValues
import android.content.Context
import android.graphics.BitmapFactory
import android.net.Uri
import android.os.Build
import android.provider.MediaStore
import com.yuka.notes.core.GalleryNames
import java.io.File

object GallerySaver {
    fun savedUri(context: Context, noteId: String, name: String): Uri? =
        context.getSharedPreferences("gallery-saves-v1", Context.MODE_PRIVATE)
            .getString(GalleryNames.key(noteId, name), null)?.let(Uri::parse)

    fun readable(context: Context, uri: Uri): Boolean = runCatching {
        context.contentResolver.openInputStream(uri)?.use { it.read() >= 0 } == true
    }.getOrDefault(false)

    /** Serialize taps so concurrent saves cannot generate duplicate MediaStore rows. */
    @Synchronized fun save(context: Context, note: Note, ref: ImageRef, file: File): String {
        require(Build.VERSION.SDK_INT >= 29) { "当前系统暂不支持直接保存到相册，需要 Android 10 或更新版本" }
        val resolver = context.contentResolver
        val preferences = context.getSharedPreferences("gallery-saves-v1", Context.MODE_PRIVATE)
        val key = GalleryNames.key(note.id, ref.name)
        fun finish(uri: Uri, message: String): String {
            check(resolver.openInputStream(uri)?.use { ImageHandoff.matches(it, ref) } == true) { "相册文件校验失败，App 原件已保留" }
            check(preferences.edit().putString(key, uri.toString()).commit()) { "图片索引保存失败，App 原件已保留" }
            if (note.isFromDesktop && !ImageHandoff.releasePrivateCopy(file, ref) { resolver.openInputStream(uri) })
                return "$message · 暂存文件稍后清理"
            return message
        }
        val remembered = savedUri(context, note.id, ref.name)
        if (remembered != null && readable(context, remembered))
            return finish(remembered, "已在相册中，App 使用同一份图片")
        require(file.isFile && file.length() > 0) { "图片尚未下载完成，请联网后重试" }
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeFile(file.absolutePath, bounds)
        require(bounds.outWidth > 0 && bounds.outHeight > 0) { "图片无法解码，请从电脑重新发送" }
        val mime = bounds.outMimeType ?: "image/jpeg"
        val ext = when (mime) {
            "image/png" -> "png"; "image/webp" -> "webp"; "image/gif" -> "gif"
            "image/bmp", "image/x-ms-bmp" -> "bmp"; "image/heic" -> "heic"
            "image/heif" -> "heif"; "image/avif" -> "avif"; else -> "jpg"
        }
        val name = GalleryNames.fileName(note.id, note.createdAt, ref.name, ext)
        val collection = MediaStore.Images.Media.EXTERNAL_CONTENT_URI
        // Also deduplicate after process restart or loss of the small preference cache.
        resolver.query(collection, arrayOf(MediaStore.Images.Media._ID),
            "${MediaStore.Images.Media.DISPLAY_NAME} = ? AND ${MediaStore.Images.Media.RELATIVE_PATH} = ?",
            arrayOf(name, "Pictures/NoteDrop/"), null)?.use { cursor ->
            if (cursor.moveToFirst()) {
                val existing = android.content.ContentUris.withAppendedId(collection, cursor.getLong(0))
                if (readable(context, existing)) return finish(existing, "已在相册中，App 使用同一份图片")
            }
        }
        val values = ContentValues().apply {
            put(MediaStore.Images.Media.DISPLAY_NAME, name)
            put(MediaStore.Images.Media.MIME_TYPE, mime)
            put(MediaStore.Images.Media.RELATIVE_PATH, "Pictures/NoteDrop")
            put(MediaStore.Images.Media.IS_PENDING, 1)
        }
        val uri = resolver.insert(collection, values) ?: error("无法创建相册文件，请检查剩余空间")
        var published = false
        try {
            val output = resolver.openOutputStream(uri) ?: error("无法写入相册，请检查剩余空间")
            output.use { out -> file.inputStream().use { it.copyTo(out) } }
            values.clear(); values.put(MediaStore.Images.Media.IS_PENDING, 0)
            check(resolver.update(uri, values, null, null) > 0) { "相册保存未完成，请重试" }
            published = true
            return finish(uri, "已保存到相册 · Pictures/NoteDrop")
        } catch (failure: Exception) {
            if (!published) runCatching { resolver.delete(uri, null, null) } // Only the incomplete row created above.
            throw failure
        }
    }
}
