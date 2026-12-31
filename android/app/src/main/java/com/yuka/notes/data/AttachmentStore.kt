package com.yuka.notes.data

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Matrix
import android.media.ExifInterface
import android.net.Uri
import com.yuka.notes.core.AtomicFile
import java.io.File
import java.security.MessageDigest

/**
 * 图片附件管理。
 *
 * 存储策略（对应你选的「压缩后存，发送时可选原图」）：
 *   attachments/<noteId>/disp.jpg   显示用，长边 ≤ 2048、JPEG q85   —— 主力，够看清楚细节
 *   attachments/<noteId>/thumb.jpg  列表缩略图，长边 ≤ 384          —— 省内存，滚动不卡
 *   attachments/<noteId>/orig.<ext> 原图，**只在打开「保留原图」时**才存 —— 手机只剩十几 G，默认不存
 *
 * 发送时若开了「发送原图」且有 orig，则发 orig；否则发 disp。
 * 两条路都不改内容语义：服务端只是把收到的字节原样存下来。
 */
class AttachmentStore(private val root: File) {

    private val dir = File(root, "attachments")

    fun dirFor(noteId: String): File = File(dir, noteId)

    fun fileFor(noteId: String, name: String): File = File(dirFor(noteId), name)

    fun exists(noteId: String, name: String): Boolean = fileFor(noteId, name).isFile

    /** 删除某条笔记的全部附件（墓碑同步时用）。 */
    fun deleteNote(noteId: String): Boolean {
        val d = dirFor(noteId)
        return !d.exists() || d.deleteRecursively()
    }

    /** Delete one validated attachment; never remove the batch directory. */
    fun deleteImage(noteId: String, name: String): Boolean {
        require(Note.isValidId(noteId) && ImageRef.fromJson(mapOf("name" to name)) != null)
        val target = fileFor(noteId, name)
        require(target.canonicalFile.parentFile == dirFor(noteId).canonicalFile)
        return !target.exists() || (target.isFile && target.delete())
    }

    data class Imported(
        val imageRefs: List<ImageRef>,
        /** 显示图名 → 原图名（仅当保留了原图） */
        val originalNames: Map<String, String>,
        val totalBytes: Long,
    )

    /**
     * 导入一张图片：解码 → 按 EXIF 摆正 → 压缩 → 写 disp/thumb（可选写 orig）。
     *
     * @param namePrefix 多图时用来区分（"1-"、"2-"…），单图传空串
     * @param storeOriginal 是否额外保留原图（默认 false：手机空间很紧）
     * @return 成功返回引用信息；解码失败返回 null（调用方应提示「这张图读不出来」而不是静默跳过）
     */
    fun importImage(
        context: Context,
        noteId: String,
        uri: Uri,
        storeOriginal: Boolean,
        namePrefix: String = "",
    ): Imported? {
        val targetDir = dirFor(noteId)
        if (!AtomicFile.ensureDir(targetDir)) return null

        val originalBytes = try {
            context.contentResolver.openInputStream(uri)?.use { it.readBytes() }
        } catch (e: Exception) {
            null
        } ?: return null

        // 先只读边界，拿到原尺寸；再按需采样，避免把 8000px 的图整块读进内存
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeByteArray(originalBytes, 0, originalBytes.size, bounds)
        if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return null

        val maxSide = maxOf(bounds.outWidth, bounds.outHeight)
        val decoded = decodeScaled(originalBytes, maxSide, DISPLAY_MAX) ?: return null
        val rotated = applyExifRotation(originalBytes, decoded)
        // 关键：inSampleSize 只能按 2 的幂降采样，3000px 的图 sample 仍是 1，
        // 于是「长边 ≤ 2048」这个承诺必须靠这一步精确缩放来兑现，否则等于原样存了原图。
        val display = scaleToMax(rotated, DISPLAY_MAX)

        val dispName = "$namePrefix$DISP_NAME"
        val thumbName = "$namePrefix$THUMB_NAME"
        if (!writeJpeg(File(targetDir, dispName), display, DISPLAY_QUALITY)) {
            if (display !== rotated) display.recycle()
            if (rotated !== decoded) rotated.recycle()
            return null
        }
        val thumb = scaleToMax(display, THUMB_MAX)
        val thumbOk = writeJpeg(File(targetDir, thumbName), thumb, THUMB_QUALITY)
        if (thumb !== display) thumb.recycle()
        if (!thumbOk) {
            if (display !== rotated) display.recycle()
            if (rotated !== decoded) rotated.recycle()
            return null
        }

        var origName: String? = null
        if (storeOriginal) {
            val ext = extensionOf(bounds)
            val name = "$namePrefix$ORIG_PREFIX$ext"
            if (AtomicFile.writeBytes(File(targetDir, name), originalBytes) != null) origName = name
        }

        // 记的是**实际写盘的显示图**尺寸，不是原图尺寸：
        // 这两个数字会跟着消息上传到电脑，谎报会让导出侧的版式算错。
        val ref = ImageRef(
            name = dispName,
            w = display.width,
            h = display.height,
            bytes = File(targetDir, dispName).length(),
            sha256 = sha256Of(File(targetDir, dispName)),
        )
        if (display !== rotated) display.recycle()
        if (rotated !== decoded) rotated.recycle()

        return Imported(
            imageRefs = listOf(ref),
            originalNames = if (origName != null) mapOf(dispName to origName) else emptyMap(),
            totalBytes = originalBytes.size.toLong(),
        )
    }

    /** 发送时该发哪个文件：优先原图（若开了开关且存在），否则显示图。 */
    fun fileToSend(noteId: String, ref: ImageRef, preferOriginal: Boolean): File? {
        if (preferOriginal) {
            // 多图时名字形如 "2-disp.jpg"，前缀就是 "2-"，原图是 "2-orig.png"
            val prefix = ref.name.removeSuffix(DISP_NAME)
            val dir = dirFor(noteId)
            val orig = dir.listFiles { f -> f.name.startsWith("$prefix$ORIG_PREFIX") }?.firstOrNull()
            if (orig != null && orig.isFile) return orig
        }
        val f = fileFor(noteId, ref.name)
        return if (f.isFile) f else null
    }

    fun totalBytes(): Long {
        var sum = 0L
        dir.walkTopDown().filter { it.isFile }.forEach { sum += it.length() }
        return sum
    }

    /* ------------------------------------------------------------------ 内部 */

    private fun decodeScaled(bytes: ByteArray, originalMaxSide: Int, targetMax: Int): Bitmap? {
        val sample = com.yuka.notes.core.ImageMath.sampleSizeFor(originalMaxSide, targetMax)
        val opts = BitmapFactory.Options().apply { inSampleSize = sample }
        return try {
            BitmapFactory.decodeByteArray(bytes, 0, bytes.size, opts)
        } catch (e: OutOfMemoryError) {
            null
        } catch (e: Exception) {
            null
        }
    }

    private fun applyExifRotation(bytes: ByteArray, bitmap: Bitmap): Bitmap {
        val orientation = try {
            // 从内存字节读 EXIF：不依赖文件路径，避免先落盘再摆正的往返
            val ei = ExifInterface(java.io.ByteArrayInputStream(bytes))
            ei.getAttributeInt(ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL)
        } catch (e: Exception) {
            ExifInterface.ORIENTATION_NORMAL
        }
        val matrix = Matrix()
        when (orientation) {
            ExifInterface.ORIENTATION_ROTATE_90 -> matrix.postRotate(90f)
            ExifInterface.ORIENTATION_ROTATE_180 -> matrix.postRotate(180f)
            ExifInterface.ORIENTATION_ROTATE_270 -> matrix.postRotate(270f)
            ExifInterface.ORIENTATION_FLIP_HORIZONTAL -> matrix.postScale(-1f, 1f)
            ExifInterface.ORIENTATION_FLIP_VERTICAL -> matrix.postScale(1f, -1f)
            ExifInterface.ORIENTATION_TRANSPOSE -> {
                matrix.postRotate(90f); matrix.postScale(-1f, 1f)
            }
            ExifInterface.ORIENTATION_TRANSVERSE -> {
                matrix.postRotate(270f); matrix.postScale(-1f, 1f)
            }
            else -> return bitmap
        }
        return try {
            val out = Bitmap.createBitmap(bitmap, 0, 0, bitmap.width, bitmap.height, matrix, true)
            if (out !== bitmap) bitmap.recycle()
            out
        } catch (e: Exception) {
            bitmap
        }
    }

    private fun scaleToMax(src: Bitmap, maxSide: Int): Bitmap {
        val (w, h) = com.yuka.notes.core.ImageMath.scaledSize(src.width, src.height, maxSide)
        if (w == src.width && h == src.height) return src
        return try {
            Bitmap.createScaledBitmap(src, w, h, true)
        } catch (e: Exception) {
            src
        }
    }

    private fun writeJpeg(target: File, bitmap: Bitmap, quality: Int): Boolean = try {
        val tmp = File(target.parentFile, target.name + ".tmp")
        java.io.FileOutputStream(tmp).use { out ->
            bitmap.compress(Bitmap.CompressFormat.JPEG, quality, out)
        }
        val ok = tmp.renameTo(target) || run {
            tmp.copyTo(target, overwrite = true); tmp.delete(); target.isFile
        }
        ok
    } catch (e: Exception) {
        false
    }

    private fun extensionOf(bounds: BitmapFactory.Options): String {
        val mime = bounds.outMimeType?.lowercase() ?: ""
        return when {
            mime.contains("png") -> "png"
            mime.contains("webp") -> "webp"
            mime.contains("heic") || mime.contains("heif") -> "heic"
            else -> "jpg"
        }
    }

    internal fun sha256Of(file: File): String? = try {
        val digest = MessageDigest.getInstance("SHA-256")
        file.inputStream().use { input ->
            val buf = ByteArray(64 * 1024)
            while (true) {
                val n = input.read(buf)
                if (n <= 0) break
                digest.update(buf, 0, n)
            }
        }
        digest.digest().joinToString("") { "%02x".format(it) }
    } catch (e: Exception) {
        null
    }

    companion object {
        const val DISPLAY_MAX = 2048
        const val THUMB_MAX = 384
        const val DISPLAY_QUALITY = 85
        const val THUMB_QUALITY = 80
        const val DISP_NAME = "disp.jpg"
        const val THUMB_NAME = "thumb.jpg"
        const val ORIG_PREFIX = "orig."
    }
}
