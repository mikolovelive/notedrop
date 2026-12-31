package com.yuka.notes.ui.theme

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.sp

/**
 * 视觉基调：**樱花奶油 × Material You**（与 PC 桌面工作台和 Web 端同源配色）。
 *
 * 亮色采用奶油粉白底色 + 樱粉主色 + 薰衣草辅色 + 柔紫灰文字；
 * 暗色采用柔和夜间樱花紫灰，长时间记录与阅读不刺眼。
 */
object AppColors {
    // 亮色 · 樱花奶油
    val CreamBg = Color(0xFFFDF6F9)
    val CardWhite = Color(0xFFFFFFFF)
    val SakuraSurfaceAlt = Color(0xFFFFF5F8)
    val SakuraSurfaceDeep = Color(0xFFFAEEF4)
    val InkLight = Color(0xFF4A4453)
    val InkDimLight = Color(0xFF847B90)
    val HairlineLight = Color(0xFFF2E2EA)

    // 暗色 · 夜间樱花
    val NightBg = Color(0xFF19151E)
    val NightCard = Color(0xFF241E2C)
    val NightSurfaceAlt = Color(0xFF2C2536)
    val InkDark = Color(0xFFF3ECF6)
    val InkDimDark = Color(0xFFB9AEC8)
    val HairlineDark = Color(0xFF3A3146)

    // 樱粉主色 & 薰衣草辅色
    val Sakura = Color(0xFFE86A92)
    val SakuraBright = Color(0xFFFF8FB1)
    val SakuraDark = Color(0xFFFF9EBC)
    val SakuraSoft = Color(0xFFFFEAF1)
    val SakuraSoftDark = Color(0xFF432837)
    val SakuraDeepText = Color(0xFF662940)

    val Lavender = Color(0xFF7B66D6)
    val LavenderDark = Color(0xFFC7B8FF)
    val LavenderSoft = Color(0xFFF2EEFF)
    val LavenderSoftDark = Color(0xFF322A49)

    /** 状态色：送达=薄荷绿，排队=暖杏，失败=柔红。 */
    val Sent = Color(0xFF2D8559)
    val SentDark = Color(0xFF7FD9AB)
    val Queued = Color(0xFFB6682C)
    val QueuedDark = Color(0xFFF3B584)
    val Failed = Color(0xFFD95B6E)
    val FailedDark = Color(0xFFF58A9A)
}

private val LightScheme = lightColorScheme(
    primary = AppColors.Sakura,
    onPrimary = Color.White,
    primaryContainer = AppColors.SakuraSoft,
    onPrimaryContainer = AppColors.SakuraDeepText,
    secondary = AppColors.Lavender,
    onSecondary = Color.White,
    secondaryContainer = AppColors.LavenderSoft,
    onSecondaryContainer = Color(0xFF4C3A99),
    tertiary = AppColors.Sent,
    onTertiary = Color.White,
    surfaceTint = AppColors.SakuraBright,
    background = AppColors.CreamBg,
    onBackground = AppColors.InkLight,
    surface = AppColors.CardWhite,
    onSurface = AppColors.InkLight,
    surfaceVariant = AppColors.SakuraSurfaceAlt,
    onSurfaceVariant = AppColors.InkDimLight,
    outline = AppColors.HairlineLight,
    outlineVariant = AppColors.HairlineLight,
    error = AppColors.Failed,
)

private val DarkScheme = darkColorScheme(
    primary = AppColors.SakuraDark,
    onPrimary = Color(0xFF3B1323),
    primaryContainer = AppColors.SakuraSoftDark,
    onPrimaryContainer = Color(0xFFFFD9E6),
    secondary = AppColors.LavenderDark,
    onSecondary = Color(0xFF24194A),
    secondaryContainer = AppColors.LavenderSoftDark,
    onSecondaryContainer = Color(0xFFE4DCFF),
    tertiary = AppColors.SentDark,
    onTertiary = Color(0xFF0E2B1D),
    surfaceTint = AppColors.SakuraDark,
    background = AppColors.NightBg,
    onBackground = AppColors.InkDark,
    surface = AppColors.NightCard,
    onSurface = AppColors.InkDark,
    surfaceVariant = AppColors.NightSurfaceAlt,
    onSurfaceVariant = AppColors.InkDimDark,
    outline = AppColors.HairlineDark,
    outlineVariant = AppColors.HairlineDark,
    error = AppColors.FailedDark,
)

@Composable
fun NoteDropTheme(darkTheme: Boolean = isSystemInDarkTheme(), content: @Composable () -> Unit) {
    MaterialTheme(
        colorScheme = if (darkTheme) DarkScheme else LightScheme,
        typography = MaterialTheme.typography.copy(
            bodyLarge = MaterialTheme.typography.bodyLarge.copy(fontSize = 16.sp, lineHeight = 24.sp),
            bodyMedium = MaterialTheme.typography.bodyMedium.copy(fontSize = 15.sp, lineHeight = 22.sp),
            titleMedium = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.SemiBold),
        ),
        content = content,
    )
}
