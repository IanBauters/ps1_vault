// Scan a case's barcode and see straight away whether it's in the vault.
package be.ianbauters.ps1vault

import android.Manifest
import android.content.pm.PackageManager
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.camera.core.CameraSelector
import androidx.camera.core.ImageAnalysis
import androidx.camera.core.Preview
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.camera.view.PreviewView
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.CameraAlt
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.Favorite
import androidx.compose.material.icons.rounded.Search
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalLifecycleOwner
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.content.ContextCompat
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.google.mlkit.vision.barcode.BarcodeScannerOptions
import com.google.mlkit.vision.barcode.BarcodeScanning
import com.google.mlkit.vision.barcode.common.Barcode
import com.google.mlkit.vision.common.InputImage
import java.util.concurrent.Executors

@Composable
fun ScanScreen(vm: AppVM, onOpen: (Game) -> Unit, onSearch: () -> Unit) {
    val w = LocalWarm.current
    val ctx = LocalContext.current
    var allowed by remember { mutableStateOf(ContextCompat.checkSelfPermission(ctx, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) }
    val ask = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { allowed = it }
    LaunchedEffect(Unit) { if (!allowed) ask.launch(Manifest.permission.CAMERA) }

    val col by vm.collection.collectAsStateWithLifecycle()
    var code by remember { mutableStateOf<String?>(null) }
    val games = remember(col) { group(col) }
    val match = remember(code, games) { code?.let { c -> games.firstOrNull { g -> g.editions.any { it.hasBarcode(c) } } } }
    var teaching by remember { mutableStateOf(false) }

    Column(Modifier.fillMaxSize().statusBarsPadding().padding(horizontal = 20.dp)) {
        Spacer(Modifier.height(18.dp))
        Text("Scan", style = MaterialTheme.typography.displaySmall, color = w.ink)
        Text("Hold the barcode on the back of a case in the frame.", style = MaterialTheme.typography.bodySmall, color = w.sub)
        Spacer(Modifier.height(16.dp))
        Box(Modifier.fillMaxWidth().weight(1f).clip(RoundedCornerShape(30.dp)).background(w.card), contentAlignment = Alignment.Center) {
            if (allowed) {
                Camera(paused = code != null) { found -> if (code == null) code = found }
                // a soft frame to aim with
                Box(Modifier.fillMaxWidth(0.78f).height(130.dp).clip(RoundedCornerShape(22.dp)).background(Color.White.copy(alpha = 0.10f)))
            } else {
                Column(horizontalAlignment = Alignment.CenterHorizontally, modifier = Modifier.padding(24.dp)) {
                    Icon(Icons.Rounded.CameraAlt, null, tint = w.sub, modifier = Modifier.size(40.dp))
                    Spacer(Modifier.height(10.dp))
                    Text("The camera is needed to read barcodes.", style = MaterialTheme.typography.bodyMedium, color = w.sub)
                    Spacer(Modifier.height(14.dp))
                    Pill("Allow the camera", on = true) { ask.launch(Manifest.permission.CAMERA) }
                }
            }
        }
        Spacer(Modifier.height(14.dp))
        // the answer
        Box(Modifier.fillMaxWidth().heightIn(min = 120.dp)) {
            val c = code
            when {
                c == null -> Row(
                    Modifier.fillMaxWidth().clip(RoundedCornerShape(24.dp)).background(w.pill).clickable(onClick = onSearch).padding(18.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Icon(Icons.Rounded.Search, null, tint = w.sub)
                    Spacer(Modifier.width(12.dp))
                    Text("No barcode? Search by title instead", style = MaterialTheme.typography.bodyMedium, color = w.ink)
                }
                match != null -> Answer(
                    vm, match,
                    headline = if (match.owned) "You have this" else "On your wanted list",
                    color = if (match.owned) w.good else w.want,
                    onOpen = { onOpen(match) }, onAgain = { code = null },
                )
                else -> Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(24.dp)).background(w.banner).padding(18.dp)) {
                    Text("Not in your vault", style = MaterialTheme.typography.headlineSmall, color = w.bannerInk)
                    Text("Barcode $c. Own it? Tap I have this and pick it, and the vault remembers this case. Want it? Search for it and tap the heart.", style = MaterialTheme.typography.bodySmall, color = w.bannerInk.copy(alpha = .8f))
                    Spacer(Modifier.height(12.dp))
                    Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                        Pill("I have this", on = true) { teaching = true }
                        Pill("Search", on = false, onClick = onSearch)
                        Pill("Scan another", on = false) { code = null }
                    }
                }
            }
        }
        Spacer(Modifier.height(16.dp))
    }
    val c = code
    if (teaching && c != null) TeachSheet(vm, games, c, onClose = { teaching = false })
}

/** Pick which of your games (and which edition) this case is. */
@Composable
private fun TeachSheet(vm: AppVM, games: List<Game>, code: String, onClose: () -> Unit) {
    val w = LocalWarm.current
    androidx.activity.compose.BackHandler(onBack = onClose)
    var q by remember { mutableStateOf("") }
    var pick by remember { mutableStateOf<Game?>(null) }
    val list = remember(q, games) {
        games.filter { q.isBlank() || it.title.contains(q, true) || it.editions.any { e -> e.serial?.contains(q, true) == true } }
            .sortedByDescending { it.owned }
    }
    androidx.compose.material3.Surface(color = w.bg, modifier = Modifier.fillMaxSize()) {
        Column(Modifier.fillMaxSize().statusBarsPadding().padding(horizontal = 20.dp)) {
            Row(Modifier.padding(top = 14.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(if (pick == null) "Which game is it?" else "Which edition?", style = MaterialTheme.typography.headlineSmall, color = w.ink, modifier = Modifier.weight(1f))
                androidx.compose.material3.IconButton(onClick = { if (pick != null) pick = null else onClose() }) {
                    Icon(Icons.Rounded.Close, "Close", tint = w.ink)
                }
            }
            Text("Barcode $code", style = MaterialTheme.typography.bodySmall, color = w.sub)
            Spacer(Modifier.height(12.dp))
            val g = pick
            if (g == null) {
                SearchField(q, { q = it }, "Search your collection")
                androidx.compose.foundation.lazy.LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(vertical = 12.dp)) {
                    items(list.size) { i ->
                        val game = list[i]
                        Row(
                            Modifier.fillMaxWidth().clip(RoundedCornerShape(18.dp)).clickable {
                                val eds = game.editions
                                if (eds.size == 1) vm.teachBarcode(eds[0], code, onClose) else pick = game
                            }.padding(vertical = 8.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Cover(vm, game.cover, game.title, Modifier.size(56.dp))
                            Spacer(Modifier.width(12.dp))
                            Column(Modifier.weight(1f)) {
                                Kicker(game)
                                Text(game.title, style = MaterialTheme.typography.titleMedium, color = w.ink)
                            }
                        }
                    }
                }
            } else {
                g.editions.forEach { e ->
                    Row(
                        Modifier.fillMaxWidth().padding(vertical = 6.dp).clip(RoundedCornerShape(20.dp)).background(w.card).clickable { vm.teachBarcode(e, code, onClose) }.padding(16.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Column(Modifier.weight(1f)) {
                            Text(listOfNotNull(e.region, e.label).joinToString(" · "), style = MaterialTheme.typography.titleMedium, color = w.ink)
                            Text(listOfNotNull(e.serial, if (e.owned) null else "wanted").joinToString(" · "), style = MaterialTheme.typography.bodySmall, color = w.sub)
                        }
                        if (e.barcodes.isNotEmpty()) Text("${e.barcodes.size} barcode${if (e.barcodes.size == 1) "" else "s"}", style = MaterialTheme.typography.bodySmall, color = w.sub)
                    }
                }
            }
        }
    }
}

@Composable
private fun Answer(vm: AppVM, g: Game, headline: String, color: Color, onOpen: () -> Unit, onAgain: () -> Unit) {
    val w = LocalWarm.current
    Row(
        Modifier.fillMaxWidth().clip(RoundedCornerShape(24.dp)).background(w.card).clickable(onClick = onOpen).padding(14.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Cover(vm, g.cover, g.title, Modifier.size(92.dp))
        Spacer(Modifier.width(14.dp))
        Column(Modifier.weight(1f)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                if (!g.owned) { Icon(Icons.Rounded.Favorite, null, tint = color, modifier = Modifier.size(16.dp)); Spacer(Modifier.width(6.dp)) }
                Text(headline.uppercase(), style = MaterialTheme.typography.labelSmall, color = color)
            }
            Text(g.title, style = MaterialTheme.typography.titleMedium, color = w.ink)
            Kicker(g)
            Spacer(Modifier.height(8.dp))
            Text("Scan another", style = MaterialTheme.typography.labelLarge, color = w.accent, modifier = Modifier.clip(CircleShape).clickable(onClick = onAgain).padding(vertical = 4.dp))
        }
    }
}

@androidx.annotation.OptIn(androidx.camera.core.ExperimentalGetImage::class)
@Composable
private fun Camera(paused: Boolean, onCode: (String) -> Unit) {
    val ctx = LocalContext.current
    val owner = LocalLifecycleOwner.current
    val latestPaused by rememberUpdatedState(paused)
    val latestOnCode by rememberUpdatedState(onCode)
    val scanner = remember {
        BarcodeScanning.getClient(
            BarcodeScannerOptions.Builder().setBarcodeFormats(Barcode.FORMAT_EAN_13, Barcode.FORMAT_EAN_8, Barcode.FORMAT_UPC_A, Barcode.FORMAT_UPC_E).build(),
        )
    }
    val executor = remember { Executors.newSingleThreadExecutor() }
    DisposableEffect(Unit) { onDispose { scanner.close(); executor.shutdown() } }
    AndroidView(
        factory = { c ->
            val view = PreviewView(c).apply { scaleType = PreviewView.ScaleType.FILL_CENTER }
            val future = ProcessCameraProvider.getInstance(c)
            future.addListener({
                val provider = future.get()
                val preview = Preview.Builder().build().also { it.setSurfaceProvider(view.surfaceProvider) }
                val analysis = ImageAnalysis.Builder().setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST).build()
                analysis.setAnalyzer(executor) { proxy ->
                    val media = proxy.image
                    if (media == null || latestPaused) { proxy.close(); return@setAnalyzer }
                    scanner.process(InputImage.fromMediaImage(media, proxy.imageInfo.rotationDegrees))
                        .addOnSuccessListener { codes -> codes.firstOrNull { !it.rawValue.isNullOrBlank() }?.rawValue?.let { v -> ContextCompat.getMainExecutor(c).execute { latestOnCode(v) } } }
                        .addOnCompleteListener { proxy.close() }
                }
                runCatching {
                    provider.unbindAll()
                    provider.bindToLifecycle(owner, CameraSelector.DEFAULT_BACK_CAMERA, preview, analysis)
                }
            }, ContextCompat.getMainExecutor(c))
            view
        },
        modifier = Modifier.fillMaxSize(),
    )
}
