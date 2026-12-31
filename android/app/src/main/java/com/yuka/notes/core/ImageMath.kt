package com.yuka.notes.core

/**
 * 图片尺寸算术 —— 刻意**不依赖任何 Android 类型**，因此可以在纯 JVM 里直接测。
 *
 * 为什么值得单独抽出来：这里的 bug 不会崩、不会报错，只会悄悄地把「压缩存储」变成
 * 「原图照存」—— 手机空间被吃掉是唯一的信号。而这类算术恰恰是纯函数，测得动就该测。
 */
object ImageMath {

    /**
     * 按长边上限算出等比缩放后的尺寸。
     * 不放大小图（返回原尺寸），并且保证长边**恰好**是 maxSide（不是「不超过 2 倍」那种模糊保证）。
     */
    fun scaledSize(width: Int, height: Int, maxSide: Int): Pair<Int, Int> {
        if (width <= 0 || height <= 0 || maxSide <= 0) return width to height
        val cur = if (width > height) width else height
        if (cur <= maxSide) return width to height
        val ratio = maxSide.toFloat() / cur
        val w = (width * ratio).toInt().coerceAtLeast(1)
        val h = (height * ratio).toInt().coerceAtLeast(1)
        return w to h
    }

    /**
     * BitmapFactory 的 inSampleSize：只能取 2 的幂。
     *
     * 关键点：它只是**粗降采样**（保证解码后的位图不超过目标的 2 倍），
     * 不能当作「已经缩到目标尺寸」来用 —— 3000px 的图这里算出来仍是 1，
     * 必须再走一次 [scaledSize] 精确缩放。
     */
    fun sampleSizeFor(maxSide: Int, target: Int): Int {
        if (maxSide <= 0 || target <= 0) return 1
        var sample = 1
        while (maxSide / (sample * 2) >= target) sample *= 2
        return sample
    }

    /** 粗降采样后的长边（用于给 inSampleSize 之后的结果做上界估算）。 */
    fun maxSideAfterSampling(maxSide: Int, sample: Int): Int =
        if (sample <= 1) maxSide else maxSide / sample
}
