package com.yuka.notes.core

import android.content.ContentResolver
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.Uri
import com.google.zxing.BinaryBitmap
import com.google.zxing.DecodeHintType
import com.google.zxing.RGBLuminanceSource
import com.google.zxing.common.GlobalHistogramBinarizer
import com.google.zxing.common.HybridBinarizer
import com.google.zxing.qrcode.QRCodeReader

/**
 * 零权限扫码配对解码器：
 * 通过系统相机拍照（FileProvider + TakePicture）或系统 Photo Picker 选图后，
 * 使用纯 Java ZXing QRCodeReader 在本地解码 NOTE1 / NOTE2 配对串，不申请任何相机或存储权限。
 */
object QrDecoder {
    private val hints = mapOf(
        DecodeHintType.TRY_HARDER to true,
        DecodeHintType.CHARACTER_SET to "UTF-8",
    )

    fun decodeUri(resolver: ContentResolver, uri: Uri): String? {
        // 先尝试较清晰分辨率，失败再降采样一次以兼容屏幕摩尔纹 / 高像素拍照图
        for (maxSide in intArrayOf(1280, 768)) {
            val bmp = loadScaledBitmap(resolver, uri, maxSide) ?: continue
            try {
                val text = decodeBitmap(bmp)
                if (!text.isNullOrBlank()) return text.trim()
            } finally {
                bmp.recycle()
            }
        }
        return null
    }

    fun decodeBitmap(bitmap: Bitmap): String? {
        val w = bitmap.width
        val h = bitmap.height
        if (w <= 0 || h <= 0) return null
        val pixels = IntArray(w * h)
        bitmap.getPixels(pixels, 0, w, 0, 0, w, h)
        val source = RGBLuminanceSource(w, h, pixels)
        val reader = QRCodeReader()
        return tryDecode(reader, BinaryBitmap(HybridBinarizer(source)))
            ?: tryDecode(reader, BinaryBitmap(GlobalHistogramBinarizer(source)))
    }

    private fun tryDecode(reader: QRCodeReader, binary: BinaryBitmap): String? {
        return try {
            reader.decode(binary, hints).text
        } catch (_: Exception) {
            null
        } finally {
            reader.reset()
        }
    }

    private fun loadScaledBitmap(resolver: ContentResolver, uri: Uri, maxSide: Int): Bitmap? {
        return try {
            val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
            resolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, bounds) }
            val rawW = bounds.outWidth
            val rawH = bounds.outHeight
            if (rawW <= 0 || rawH <= 0) return null
            var sample = 1
            while (rawW / sample > maxSide * 2 || rawH / sample > maxSide * 2) {
                sample *= 2
            }
            val opts = BitmapFactory.Options().apply {
                inSampleSize = sample
                inPreferredConfig = Bitmap.Config.ARGB_8888
            }
            val decoded = resolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, opts) }
                ?: return null
            val longest = maxOf(decoded.width, decoded.height)
            if (longest <= maxSide) return decoded
            val scale = maxSide.toFloat() / longest.toFloat()
            val scaled = Bitmap.createScaledBitmap(
                decoded,
                maxOf(1, (decoded.width * scale).toInt()),
                maxOf(1, (decoded.height * scale).toInt()),
                true,
            )
            if (scaled !== decoded) decoded.recycle()
            scaled
        } catch (_: Exception) {
            null
        }
    }
}
