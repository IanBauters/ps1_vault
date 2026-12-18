// Warm cream, soft rounded cards, Nunito: the look from Ian's reference.
package be.ianbauters.ps1vault

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.Font
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontVariation
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.sp

@OptIn(androidx.compose.ui.text.ExperimentalTextApi::class)
private fun nunito(w: Int) = Font(R.font.nunito, FontWeight(w), variationSettings = FontVariation.Settings(FontVariation.weight(w)))

@OptIn(androidx.compose.ui.text.ExperimentalTextApi::class)
val Nunito = FontFamily(nunito(400), nunito(600), nunito(700), nunito(800))

@Immutable
data class Warm(
    val bg: Color,
    val card: Color,
    val pill: Color,
    val ink: Color,
    val sub: Color,
    val accent: Color,
    val banner: Color,
    val bannerInk: Color,
    val good: Color,
    val want: Color,
    val region: Color,
    val bar: Color,
)

private val LightWarm = Warm(
    bg = Color(0xFFFBF6EC), card = Color(0xFFF4ECDC), pill = Color(0xFFEFE5D2), ink = Color(0xFF2B2118), sub = Color(0xFF8A7B68),
    accent = Color(0xFFE8604C), banner = Color(0xFFF3D27A), bannerInk = Color(0xFF3A2C12),
    good = Color(0xFF3E9B6B), want = Color(0xFFE58A2E), region = Color(0xFF4C7BD9), bar = Color(0xFFFFFDF8),
)
private val DarkWarm = Warm(
    bg = Color(0xFF1B1713), card = Color(0xFF26201A), pill = Color(0xFF2F2821), ink = Color(0xFFF4EBDD), sub = Color(0xFFA8987F),
    accent = Color(0xFFF07862), banner = Color(0xFF4A3B1C), bannerInk = Color(0xFFF7E3B0),
    good = Color(0xFF63C08F), want = Color(0xFFF0A24E), region = Color(0xFF7FA3EA), bar = Color(0xFF221D18),
)

val LocalWarm = staticCompositionLocalOf { LightWarm }

@Composable
fun PS1Theme(content: @Composable () -> Unit) {
    val dark = isSystemInDarkTheme()
    val w = if (dark) DarkWarm else LightWarm
    val scheme = if (dark) darkColorScheme(primary = w.accent, background = w.bg, surface = w.bg, onBackground = w.ink, onSurface = w.ink)
        else lightColorScheme(primary = w.accent, background = w.bg, surface = w.bg, onBackground = w.ink, onSurface = w.ink)
    val type = Typography(
        displaySmall = TextStyle(fontFamily = Nunito, fontWeight = FontWeight(800), fontSize = 34.sp, lineHeight = 38.sp),
        headlineSmall = TextStyle(fontFamily = Nunito, fontWeight = FontWeight(800), fontSize = 24.sp, lineHeight = 28.sp),
        titleMedium = TextStyle(fontFamily = Nunito, fontWeight = FontWeight(700), fontSize = 16.sp, lineHeight = 20.sp),
        bodyMedium = TextStyle(fontFamily = Nunito, fontWeight = FontWeight(400), fontSize = 15.sp, lineHeight = 20.sp),
        bodySmall = TextStyle(fontFamily = Nunito, fontWeight = FontWeight(400), fontSize = 13.sp, lineHeight = 17.sp),
        labelSmall = TextStyle(fontFamily = Nunito, fontWeight = FontWeight(800), fontSize = 11.sp, letterSpacing = 1.2.sp),
        labelLarge = TextStyle(fontFamily = Nunito, fontWeight = FontWeight(700), fontSize = 15.sp),
    )
    androidx.compose.runtime.CompositionLocalProvider(LocalWarm provides w) {
        MaterialTheme(colorScheme = scheme, typography = type, content = content)
    }
}
