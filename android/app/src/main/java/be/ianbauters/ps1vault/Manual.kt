// The booklet as a book: swipe to turn pages, two pages side by side in landscape,
// pinch or double-tap to zoom, and a reader mode with the ASD-STE100 text of each page.
package be.ianbauters.ps1vault

import android.content.res.Configuration
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.gestures.rememberTransformableState
import androidx.compose.foundation.gestures.transformable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.automirrored.rounded.MenuBook
import androidx.compose.material.icons.rounded.TextSnippet
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.TransformOrigin
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import coil.compose.AsyncImage
import coil.request.ImageRequest
import kotlin.math.abs

private val PaperDark = Color(0xFF14110E)

/** The pages shown together: in landscape the cover alone, then pairs (2–3, 4–5 …) like an open book. */
private fun spreads(n: Int, landscape: Boolean): List<List<Int>> {
    if (!landscape || n < 3) return (0 until n).map { listOf(it) }
    val out = mutableListOf(listOf(0))
    var i = 1
    while (i < n) {
        out += if (i + 1 < n) listOf(i, i + 1) else listOf(i)
        i += 2
    }
    return out
}

@Composable
fun ManualScreen(vm: AppVM, onClose: () -> Unit) {
    val m by vm.manual.collectAsStateWithLifecycle()
    val loading by vm.manualLoading.collectAsStateWithLifecycle()
    BackHandler(onBack = onClose)
    val manual = m ?: return
    val pages = manual.pages
    val hasImages = pages.any { it.image != null }
    var reader by rememberSaveable(manual.editionId) { mutableStateOf(false) }
    val readerMode = reader || !hasImages
    val landscape = LocalConfiguration.current.orientation == Configuration.ORIENTATION_LANDSCAPE
    // the page that is open, kept across turning the phone and switching modes
    var current by rememberSaveable(manual.editionId) { mutableIntStateOf(0) }
    val groups = remember(pages.size, landscape, readerMode) { spreads(pages.size, landscape && !readerMode) }

    Surface(color = PaperDark, contentColor = Color.White, modifier = Modifier.fillMaxSize()) {
        Column(Modifier.fillMaxSize().systemBarsPadding()) {
            // top bar
            Row(Modifier.fillMaxWidth().padding(horizontal = 8.dp, vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                IconButton(onClick = onClose) { Icon(Icons.AutoMirrored.Rounded.ArrowBack, "Close the booklet", tint = Color.White) }
                Column(Modifier.weight(1f)) {
                    Text(manual.title, style = MaterialTheme.typography.titleSmall, maxLines = 1)
                    val shown = groups.getOrNull(groups.indexOfFirst { current in it }.coerceAtLeast(0)).orEmpty().map { pages.getOrNull(it)?.page ?: (it + 1) }
                    Text(
                        if (pages.isEmpty()) (if (loading) "Loading…" else "No pages") else "Page ${shown.joinToString("–")} of ${pages.size}",
                        style = MaterialTheme.typography.bodySmall, color = Color.White.copy(alpha = .6f),
                    )
                }
                if (loading) CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp, color = Color.White.copy(alpha = .6f))
                if (hasImages && manual.hasText) {
                    TextButton(onClick = { reader = !reader }) {
                        Icon(if (reader) Icons.AutoMirrored.Rounded.MenuBook else Icons.Rounded.TextSnippet, null, tint = Color.White, modifier = Modifier.size(18.dp))
                        Spacer(Modifier.width(6.dp))
                        Text(if (reader) "Book" else "Reader", color = Color.White)
                    }
                }
            }
            if (pages.isEmpty()) {
                Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                    if (!loading) Text("This booklet has no pages yet.", color = Color.White.copy(alpha = .7f))
                }
                return@Column
            }
            val startGroup = groups.indexOfFirst { current in it }.coerceAtLeast(0)
            key(groups, readerMode) {
                val pager = rememberPagerState(initialPage = startGroup) { groups.size }
                LaunchedEffect(pager.currentPage) { current = groups[pager.currentPage].first() }
                var zoomed by remember { mutableStateOf(false) }
                HorizontalPager(
                    state = pager,
                    userScrollEnabled = !zoomed,
                    beyondViewportPageCount = 1,
                    modifier = Modifier.fillMaxSize(),
                ) { g ->
                    // a page turn: the page swings on the spine
                    val off = (pager.currentPage - g) + pager.currentPageOffsetFraction
                    Box(
                        Modifier.fillMaxSize().graphicsLayer {
                            if (!readerMode) {
                                val o = off.coerceIn(-1f, 1f)
                                rotationY = o * 28f
                                transformOrigin = TransformOrigin(if (o < 0) 0f else 1f, 0.5f)
                                cameraDistance = 14f * density
                                alpha = 1f - abs(o) * 0.35f
                            }
                        },
                    ) {
                        if (readerMode) ReaderPage(pages[groups[g].first()])
                        else Spread(vm, groups[g].map { pages[it] }, isCurrent = g == pager.currentPage, onZoom = { zoomed = it })
                    }
                }
            }
        }
    }
}

/** One or two page images, zoomable together. */
@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun Spread(vm: AppVM, items: List<ManualPage>, isCurrent: Boolean, onZoom: (Boolean) -> Unit) {
    var scale by remember { mutableFloatStateOf(1f) }
    var offset by remember { mutableStateOf(Offset.Zero) }
    // a page that is turned away loses its zoom
    LaunchedEffect(isCurrent) { if (!isCurrent) { scale = 1f; offset = Offset.Zero } }
    LaunchedEffect(scale) { if (isCurrent) onZoom(scale > 1.01f) }
    val state = rememberTransformableState { zoomChange, panChange, _ ->
        scale = (scale * zoomChange).coerceIn(1f, 5f)
        offset = if (scale <= 1.01f) Offset.Zero else offset + panChange
    }
    val ctx = LocalContext.current
    Box(
        Modifier.fillMaxSize()
            .pointerInput(Unit) {
                detectTapGestures(onDoubleTap = { tap ->
                    if (scale > 1.01f) { scale = 1f; offset = Offset.Zero }
                    else { scale = 2.5f; offset = (Offset(size.width / 2f, size.height / 2f) - tap) * 1.5f }
                })
            }
            .transformable(state, canPan = { scale > 1.01f })
            .padding(horizontal = 10.dp, vertical = 8.dp),
        contentAlignment = Alignment.Center,
    ) {
        Row(
            Modifier.graphicsLayer { scaleX = scale; scaleY = scale; translationX = offset.x; translationY = offset.y },
            horizontalArrangement = Arrangement.Center,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            items.forEach { p ->
                val ratio = if (p.width > 0 && p.height > 0) p.width.toFloat() / p.height else 1f
                Box(Modifier.weight(1f, fill = false).aspectRatio(ratio).background(Color(0xFF2A2621))) {
                    if (p.image != null) {
                        AsyncImage(
                            model = ImageRequest.Builder(ctx).data(vm.api.url(p.image)).build(),
                            imageLoader = vm.pages,
                            contentDescription = "Page ${p.page}",
                            contentScale = ContentScale.Fit,
                            modifier = Modifier.fillMaxSize(),
                        )
                    }
                }
            }
        }
    }
}

/** The STE text of one page. */
@Composable
private fun ReaderPage(p: ManualPage) {
    Column(
        Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = 22.dp, vertical = 12.dp),
    ) {
        Text("PAGE ${p.page}", style = MaterialTheme.typography.labelSmall, color = Color.White.copy(alpha = .5f))
        if (p.title.isNotBlank()) {
            Spacer(Modifier.height(4.dp))
            Text(p.title, style = MaterialTheme.typography.headlineSmall, color = Color.White)
        }
        Spacer(Modifier.height(14.dp))
        if (p.text.isBlank()) Text("There is no reader text for this page.", color = Color.White.copy(alpha = .6f))
        else MarkdownText(p.text)
        Spacer(Modifier.height(40.dp))
    }
}

/** A small markdown renderer for the manual texts: headings, lists, tables, bold, and WARNING/CAUTION notes. */
@Composable
private fun MarkdownText(md: String) {
    val body = MaterialTheme.typography.bodyLarge
    val lines = md.lines()
    var i = 0
    while (i < lines.size) {
        val line = lines[i]
        val t = line.trim()
        when {
            t.isEmpty() -> Spacer(Modifier.height(10.dp))
            t.startsWith("#") -> {
                Spacer(Modifier.height(6.dp))
                Text(inline(t.trimStart('#').trim()), style = MaterialTheme.typography.titleMedium, color = Color.White)
                Spacer(Modifier.height(4.dp))
            }
            t.startsWith("|") -> {
                // a table: all following table lines, without the |---| line
                val rows = mutableListOf<List<String>>()
                while (i < lines.size && lines[i].trim().startsWith("|")) {
                    val cells = lines[i].trim().trim('|').split("|").map { it.trim() }
                    if (!cells.all { it.matches(Regex(":?-{2,}:?")) }) rows += cells
                    i++
                }
                i--
                Column(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(vertical = 4.dp)) {
                    rows.forEachIndexed { r, cells ->
                        Row(Modifier.padding(vertical = 3.dp)) {
                            cells.forEachIndexed { c, cell ->
                                Text(
                                    inline(cell),
                                    style = body.copy(fontWeight = if (r == 0) FontWeight.SemiBold else FontWeight.Normal),
                                    color = Color.White.copy(alpha = if (r == 0) 1f else .9f),
                                    modifier = Modifier.widthIn(min = if (c == 0) 170.dp else 60.dp).padding(end = 14.dp),
                                )
                            }
                        }
                    }
                }
            }
            t.startsWith("- ") || t.startsWith("* ") || Regex("^\\d+\\. ").containsMatchIn(t) -> {
                val indent = (line.length - line.trimStart().length) / 2
                val numbered = Regex("^(\\d+)\\. ").find(t)
                val mark = numbered?.groupValues?.get(1)?.let { "$it." } ?: "•"
                val text = if (numbered != null) t.substring(numbered.value.length) else t.substring(2)
                Row(Modifier.padding(start = (indent * 18).dp, top = 2.dp, bottom = 2.dp)) {
                    Text(mark, style = body, color = Color.White.copy(alpha = .7f), modifier = Modifier.width(22.dp))
                    Text(inline(text), style = body, color = Color.White)
                }
            }
            t.startsWith("WARNING:") || t.startsWith("CAUTION:") -> {
                val warn = t.startsWith("WARNING:")
                Box(
                    Modifier.fillMaxWidth().padding(vertical = 4.dp).clip(RoundedCornerShape(10.dp))
                        .background((if (warn) Color(0xFFE0533B) else Color(0xFFE0A43B)).copy(alpha = .18f)).padding(12.dp),
                ) { Text(inline(t), style = body, color = Color.White) }
            }
            else -> Text(inline(t), style = body, color = Color.White.copy(alpha = .92f))
        }
        i++
    }
}

/** **bold**, `code` and the WARNING:/CAUTION: label. */
private fun inline(s: String): AnnotatedString = buildAnnotatedString {
    var rest = s
    for (label in listOf("WARNING:", "CAUTION:", "NOTE:")) {
        if (rest.startsWith(label)) {
            withStyle(SpanStyle(fontWeight = FontWeight.Bold)) { append(label) }
            rest = rest.removePrefix(label)
            break
        }
    }
    val re = Regex("\\*\\*(.+?)\\*\\*|`(.+?)`")
    var at = 0
    for (m in re.findAll(rest)) {
        append(rest.substring(at, m.range.first))
        if (m.groupValues[1].isNotEmpty()) withStyle(SpanStyle(fontWeight = FontWeight.Bold)) { append(m.groupValues[1]) }
        else withStyle(SpanStyle(fontFamily = FontFamily.Monospace)) { append(m.groupValues[2]) }
        at = m.range.last + 1
    }
    append(rest.substring(at))
}
