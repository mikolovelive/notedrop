package com.yuka.notes.ui

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Matrix
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.File
import com.yuka.notes.data.ImageSource
import android.content.Context
import androidx.compose.ui.platform.LocalContext

/**
 * 本地图片加载（零依赖）。
 *
 * 为什么自己写：本机装不上 Coil/Glide（Maven 不通）。而我们的需求其实很窄 ——
 * 文件在私有目录里、只要按需采样到目标尺寸即可，几十行就够，还省掉一个依赖。
 *
 * 两个必须处理的点：
 *  1. **采样**：预览图也可能是 2048px，直接解码进 ImageBitmap 会占十几 MB。按目标宽度降采样。
 *  2. **缓存**：LazyColumn 来回滚动不能每次重新解码，按「路径 + mtime」做内存缓存。
 */
private object BitmapCache {
    private val cache = object : android.util.LruCache<String, ImageBitmap>(24 * 1024 * 1024) {
        override fun sizeOf(key: String, value: ImageBitmap): Int = value.width * value.height * 4
    }
    fun get(key: String): ImageBitmap? = cache.get(key)
    fun put(key: String, bitmap: ImageBitmap) { cache.put(key, bitmap) }
}

/** 同步解码（内部已采样）。失败返回 null —— 调用方显示占位，不要崩。 */
fun decodeSampled(context: Context, source: ImageSource, maxSide: Int): ImageBitmap? {
    val key = "${source.identity}:$maxSide"
    BitmapCache.get(key)?.let { return it }

    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    source.open(context)?.use { BitmapFactory.decodeStream(it, null, bounds); true } ?: return null
    if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return null

    var sample = 1
    val curMax = maxOf(bounds.outWidth, bounds.outHeight)
    while (curMax / (sample * 2) >= maxSide) sample *= 2

    val opts = BitmapFactory.Options().apply { inSampleSize = sample }
    val decoded = try {
        source.open(context)?.use { BitmapFactory.decodeStream(it, null, opts) }
    } catch (e: OutOfMemoryError) {
        null
    } catch (e: Exception) {
        null
    } ?: return null

    // inSampleSize 只保证「≤ 2× 目标」，再精确缩一次，避免内存里留着过大的位图
    val scaled = if (maxOf(decoded.width, decoded.height) > maxSide * 1.2f) {
        val ratio = maxSide.toFloat() / maxOf(decoded.width, decoded.height)
        val out = Bitmap.createScaledBitmap(
            decoded,
            (decoded.width * ratio).toInt().coerceAtLeast(1),
            (decoded.height * ratio).toInt().coerceAtLeast(1),
            true,
        )
        if (out !== decoded) decoded.recycle()
        out
    } else {
        decoded
    }

    val image = scaled.asImageBitmap()
    BitmapCache.put(key, image)
    return image
}

/**
 * Compose 侧入口：在后台线程解码，返回 null 表示「还在加载或加载失败」。
 * 注意用 key 触发重载：文件被替换后（例如重新导入）需要刷新。
 */
data class ImageLoadState(val image: ImageBitmap? = null, val loading: Boolean = true)

@Composable
fun rememberImageState(source: ImageSource, maxSide: Int = 1024): ImageLoadState {
    val context = LocalContext.current
    val key = source.identity
    var state by remember(key, source.revision, maxSide) { mutableStateOf(ImageLoadState()) }
    LaunchedEffect(key, source.revision, maxSide) {
        val decoded = withContext(Dispatchers.IO) { runCatching { decodeSampled(context, source, maxSide) }.getOrNull() }
        state = ImageLoadState(decoded, loading = false)
    }
    return state
}

@Composable
fun rememberLocalImage(file: File, maxSide: Int = 1024): ImageBitmap? =
    rememberImageState(ImageSource(file), maxSide).image

/** 供非 Compose 代码（例如导出）复用的旋转辅助。 */
fun rotateBitmap(src: Bitmap, degrees: Float): Bitmap {
    if (degrees == 0f) return src
    val matrix = Matrix().apply { postRotate(degrees) }
    val out = Bitmap.createBitmap(src, 0, 0, src.width, src.height, matrix, true)
    if (out !== src) src.recycle()
    return out
}
