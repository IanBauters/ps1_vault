// Library, Wanted, the game page and linking to the vault.
package be.ianbauters.ps1vault

import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.GridItemSpan
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.automirrored.rounded.MenuBook
import androidx.compose.material.icons.rounded.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import coil.compose.AsyncImage
import coil.request.ImageRequest

enum class Tab(val label: String, val icon: ImageVector) {
    Library("Library", Icons.Rounded.GridView),
    Scan("Scan", Icons.Rounded.QrCodeScanner),
    Wanted("Wanted", Icons.Rounded.FavoriteBorder),
}

@Composable
fun AppRoot(vm: AppVM = viewModel()) {
    val w = LocalWarm.current
    val linked by vm.linked.collectAsStateWithLifecycle()
    Surface(color = w.bg, modifier = Modifier.fillMaxSize()) {
        if (!linked) LinkScreen(vm) else Main(vm)
    }
}

@Composable
private fun Main(vm: AppVM) {
    val w = LocalWarm.current
    var tab by rememberSaveable { mutableStateOf(Tab.Library) }
    var open by remember { mutableStateOf<Game?>(null) }
    var searchOpen by remember { mutableStateOf(false) }
    val msg by vm.message.collectAsStateWithLifecycle()
    val snack = remember { SnackbarHostState() }
    LaunchedEffect(msg) { msg?.let { snack.showSnackbar(it); vm.message.value = null } }

    Box(Modifier.fillMaxSize()) {
        Column(Modifier.fillMaxSize()) {
            Box(Modifier.weight(1f)) {
                when (tab) {
                    Tab.Library -> LibraryScreen(vm, onOpen = { open = it }, onWanted = { tab = Tab.Wanted })
                    Tab.Scan -> ScanScreen(vm, onOpen = { open = it }, onSearch = { searchOpen = true })
                    Tab.Wanted -> WantedScreen(vm, onOpen = { open = it }, onAdd = { searchOpen = true })
                }
            }
            BottomBar(tab) { tab = it }
        }
        AnimatedVisibility(open != null, enter = fadeIn(), exit = fadeOut()) {
            open?.let { g -> GameScreen(vm, g) { open = null } }
        }
        if (searchOpen) SearchSheet(vm) { searchOpen = false }
        val manual by vm.manual.collectAsStateWithLifecycle()
        if (manual != null) ManualScreen(vm) { vm.closeManual() }
        SnackbarHost(snack, Modifier.align(Alignment.BottomCenter).padding(bottom = 96.dp))
    }
}

@Composable
private fun BottomBar(tab: Tab, onTab: (Tab) -> Unit) {
    val w = LocalWarm.current
    Row(
        Modifier
            .fillMaxWidth()
            .shadow(18.dp, RoundedCornerShape(topStart = 30.dp, topEnd = 30.dp))
            .background(w.bar, RoundedCornerShape(topStart = 30.dp, topEnd = 30.dp))
            .navigationBarsPadding()
            .padding(horizontal = 18.dp, vertical = 10.dp),
        horizontalArrangement = Arrangement.SpaceAround,
    ) {
        Tab.entries.forEach { t ->
            val on = t == tab
            Column(
                Modifier.clip(RoundedCornerShape(16.dp)).clickable { onTab(t) }.padding(horizontal = 18.dp, vertical = 6.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                Icon(if (t == Tab.Wanted && on) Icons.Rounded.Favorite else t.icon, null, tint = if (on) w.accent else w.sub, modifier = Modifier.size(26.dp))
                Text(t.label, style = MaterialTheme.typography.bodySmall, fontWeight = if (on) FontWeight(800) else FontWeight(600), color = if (on) w.accent else w.sub)
            }
        }
    }
}

// ---------- Library ----------

private val FRANCHISES = listOf("Disney", "Pixar", "Star Wars")
private val REGIONS = listOf("PAL", "NTSC-U", "NTSC-J")

@Composable
private fun LibraryScreen(vm: AppVM, onOpen: (Game) -> Unit, onWanted: () -> Unit) {
    val w = LocalWarm.current
    val col by vm.collection.collectAsStateWithLifecycle()
    val syncing by vm.syncing.collectAsStateWithLifecycle()
    val online by vm.online.collectAsStateWithLifecycle()
    var franchise by rememberSaveable { mutableStateOf<String?>(null) }
    var region by rememberSaveable { mutableStateOf<String?>(null) }
    var query by rememberSaveable { mutableStateOf("") }
    val games = remember(col) { group(col) }
    val owned = games.filter { it.owned }
    val wantedCount = games.count { !it.owned }
    val shown = owned.filter { g ->
        (franchise == null || g.franchise == franchise) &&
            (region == null || g.regions.contains(region)) &&
            (query.isBlank() || g.title.contains(query, true) || g.editions.any { it.serial?.contains(query, true) == true })
    }

    LazyVerticalGrid(
        columns = GridCells.Adaptive(150.dp),
        contentPadding = PaddingValues(start = 20.dp, end = 20.dp, top = 0.dp, bottom = 24.dp),
        horizontalArrangement = Arrangement.spacedBy(16.dp),
        verticalArrangement = Arrangement.spacedBy(20.dp),
        modifier = Modifier.fillMaxSize(),
    ) {
        item(span = { GridItemSpan(maxLineSpan) }) {
            Column(Modifier.statusBarsPadding().padding(top = 18.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text("Library", style = MaterialTheme.typography.displaySmall, color = w.ink, modifier = Modifier.weight(1f))
                    IconButton(onClick = { vm.refresh() }) {
                        if (syncing) CircularProgressIndicator(Modifier.size(20.dp), color = w.sub, strokeWidth = 2.dp)
                        else Icon(Icons.Rounded.Sync, "Update from the vault", tint = w.sub)
                    }
                }
                Text(
                    when (online) { false -> "Offline · your collection as of the last update"; else -> "${owned.size} games in your vault" },
                    style = MaterialTheme.typography.bodySmall, color = w.sub,
                )
                Spacer(Modifier.height(18.dp))
                if (wantedCount > 0) Banner(wantedCount, onWanted)
                Spacer(Modifier.height(18.dp))
                SearchField(query, { query = it }, "Search title or serial")
                Spacer(Modifier.height(14.dp))
                LazyRow(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    item { Pill("All", franchise == null) { franchise = null } }
                    items(FRANCHISES) { f -> Pill(f, franchise == f) { franchise = if (franchise == f) null else f } }
                    item { Spacer(Modifier.width(6.dp)) }
                    items(REGIONS) { r -> Pill(r, region == r, outline = true) { region = if (region == r) null else r } }
                }
                Spacer(Modifier.height(6.dp))
            }
        }
        if (shown.isEmpty()) item(span = { GridItemSpan(maxLineSpan) }) {
            Empty(if (games.isEmpty()) "Nothing here yet. Pull the update button once you're on the same network as the vault." else "No games match.")
        }
        items(shown, key = { it.id }) { g -> GameTile(vm, g) { onOpen(g) } }
    }
}

@Composable
private fun Banner(count: Int, onClick: () -> Unit) {
    val w = LocalWarm.current
    Row(
        Modifier.fillMaxWidth().clip(RoundedCornerShape(26.dp)).background(w.banner).clickable(onClick = onClick).padding(20.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(Modifier.size(46.dp).clip(CircleShape).background(w.accent), contentAlignment = Alignment.Center) {
            Icon(Icons.Rounded.Favorite, null, tint = Color.White)
        }
        Spacer(Modifier.width(14.dp))
        Column(Modifier.weight(1f)) {
            Text("Still looking for $count", style = MaterialTheme.typography.headlineSmall, color = w.bannerInk)
            Text("Your wanted list, for the next market or second-hand shop.", style = MaterialTheme.typography.bodySmall, color = w.bannerInk.copy(alpha = .75f))
        }
        Icon(Icons.Rounded.ChevronRight, null, tint = w.bannerInk)
    }
}

@Composable
fun SearchField(value: String, onChange: (String) -> Unit, hint: String, onDone: (() -> Unit)? = null) {
    val w = LocalWarm.current
    Row(
        Modifier.fillMaxWidth().clip(RoundedCornerShape(50)).background(w.pill).padding(horizontal = 18.dp, vertical = 13.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(Icons.Rounded.Search, null, tint = w.sub, modifier = Modifier.size(20.dp))
        Spacer(Modifier.width(10.dp))
        Box(Modifier.weight(1f)) {
            if (value.isEmpty()) Text(hint, style = MaterialTheme.typography.bodyMedium, color = w.sub)
            BasicTextField(
                value, onChange, singleLine = true,
                textStyle = MaterialTheme.typography.bodyMedium.copy(color = w.ink),
                cursorBrush = SolidColor(w.accent),
                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
                keyboardActions = KeyboardActions(onSearch = { onDone?.invoke() }),
                modifier = Modifier.fillMaxWidth(),
            )
        }
        if (value.isNotEmpty()) Icon(Icons.Rounded.Close, "Clear", tint = w.sub, modifier = Modifier.size(20.dp).clickable { onChange("") })
    }
}

@Composable
fun Pill(text: String, on: Boolean, outline: Boolean = false, onClick: () -> Unit) {
    val w = LocalWarm.current
    Box(
        Modifier
            .clip(RoundedCornerShape(50))
            .background(if (on) w.ink else if (outline) Color.Transparent else w.pill)
            .then(if (outline && !on) Modifier.background(w.pill.copy(alpha = .45f)) else Modifier)
            .clickable(onClick = onClick)
            .padding(horizontal = 18.dp, vertical = 10.dp),
    ) {
        Text(text, style = MaterialTheme.typography.labelLarge, color = if (on) w.bg else w.ink)
    }
}

/** The small coloured capitals above a title, like BOOK / PODCAST in the reference. */
@Composable
fun Kicker(g: Game) {
    val w = LocalWarm.current
    val region = g.regions.joinToString(" · ").ifEmpty { "PS1" }
    val (txt, col) = when {
        !g.owned -> "$region · WANTED" to w.want
        g.verified -> "$region · VERIFIED" to w.good
        g.editions.any { it.discs > 0 } -> "$region · RIPPED" to w.region
        else -> "$region · NOT RIPPED" to w.sub
    }
    Text(txt.uppercase(), style = MaterialTheme.typography.labelSmall, color = col, maxLines = 1, overflow = TextOverflow.Ellipsis)
}

@Composable
private fun GameTile(vm: AppVM, g: Game, onClick: () -> Unit) {
    val w = LocalWarm.current
    Column(Modifier.clickable(onClick = onClick)) {
        Box {
            Cover(vm, g.cover, g.title, Modifier.fillMaxWidth().aspectRatio(1f))
            if (!g.owned) {
                Box(
                    Modifier.align(Alignment.BottomEnd).padding(10.dp).size(40.dp).clip(CircleShape).background(w.bg.copy(alpha = .92f))
                        .clickable { g.editions.filter { !it.owned }.forEach { vm.unwant(it) } },
                    contentAlignment = Alignment.Center,
                ) { Icon(Icons.Rounded.Favorite, "Take off the wanted list", tint = w.accent, modifier = Modifier.size(22.dp)) }
            }
        }
        Spacer(Modifier.height(10.dp))
        Kicker(g)
        Spacer(Modifier.height(2.dp))
        Text(g.title.removePrefix("Disney's ").removePrefix("Disney•Pixar "), style = MaterialTheme.typography.titleMedium, color = w.ink, maxLines = 2, overflow = TextOverflow.Ellipsis)
    }
}

@Composable
fun Cover(vm: AppVM, path: String?, title: String, modifier: Modifier) {
    val w = LocalWarm.current
    val ctx = LocalContext.current
    Box(modifier.clip(RoundedCornerShape(24.dp)).background(w.card), contentAlignment = Alignment.Center) {
        // no cover yet: the title's initials, in the card colours
        Text(
            title.removePrefix("Disney's ").split(" ").filter { it.isNotBlank() }.take(2).joinToString("") { it.take(1) }.uppercase(),
            style = MaterialTheme.typography.displaySmall, color = w.sub,
        )
        if (path != null) {
            AsyncImage(
                model = ImageRequest.Builder(ctx).data(vm.coverUrl(path)).crossfade(true).build(),
                imageLoader = vm.images, contentDescription = title, contentScale = ContentScale.Crop,
                modifier = Modifier.matchParentSize(),
            )
        }
    }
}

@Composable
fun Empty(text: String) {
    val w = LocalWarm.current
    Text(text, style = MaterialTheme.typography.bodyMedium, color = w.sub, textAlign = TextAlign.Center, modifier = Modifier.fillMaxWidth().padding(vertical = 40.dp, horizontal = 20.dp))
}

// ---------- Wanted ----------

@Composable
private fun WantedScreen(vm: AppVM, onOpen: (Game) -> Unit, onAdd: () -> Unit) {
    val w = LocalWarm.current
    val col by vm.collection.collectAsStateWithLifecycle()
    val wanted = remember(col) { group(col).filter { g -> g.editions.any { !it.owned } } }
    LazyVerticalGrid(
        columns = GridCells.Adaptive(150.dp),
        contentPadding = PaddingValues(start = 20.dp, end = 20.dp, bottom = 24.dp),
        horizontalArrangement = Arrangement.spacedBy(16.dp),
        verticalArrangement = Arrangement.spacedBy(20.dp),
        modifier = Modifier.fillMaxSize(),
    ) {
        item(span = { GridItemSpan(maxLineSpan) }) {
            Column(Modifier.statusBarsPadding().padding(top = 18.dp)) {
                Text("Wanted", style = MaterialTheme.typography.displaySmall, color = w.ink)
                Text("Releases you're still looking for. Tap a heart to take one off.", style = MaterialTheme.typography.bodySmall, color = w.sub)
                Spacer(Modifier.height(16.dp))
                Row(
                    Modifier.clip(RoundedCornerShape(50)).background(w.accent).clickable(onClick = onAdd).padding(horizontal = 20.dp, vertical = 12.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Icon(Icons.Rounded.Add, null, tint = Color.White, modifier = Modifier.size(20.dp))
                    Spacer(Modifier.width(8.dp))
                    Text("Add a game", style = MaterialTheme.typography.labelLarge, color = Color.White)
                }
                Spacer(Modifier.height(6.dp))
            }
        }
        if (wanted.isEmpty()) item(span = { GridItemSpan(maxLineSpan) }) { Empty("Nothing on your wanted list. Add games here, or with Want on a game page in the vault.") }
        items(wanted, key = { it.id }) { g -> GameTile(vm, g.copy(editions = g.editions.filter { !it.owned })) { onOpen(g) } }
    }
}

// ---------- the game page ----------

@Composable
private fun GameScreen(vm: AppVM, g0: Game, onBack: () -> Unit) {
    val w = LocalWarm.current
    BackHandler(onBack = onBack)
    val col by vm.collection.collectAsStateWithLifecycle()
    val g = remember(col) { group(col).firstOrNull { it.id == g0.id } } ?: g0
    Surface(color = w.bg, modifier = Modifier.fillMaxSize()) {
        Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).statusBarsPadding().padding(horizontal = 20.dp)) {
            Row(Modifier.padding(top = 10.dp).clip(RoundedCornerShape(50)).clickable(onClick = onBack).padding(vertical = 8.dp, horizontal = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                Icon(Icons.AutoMirrored.Rounded.ArrowBack, null, tint = w.ink)
                Spacer(Modifier.width(8.dp))
                Text("Library", style = MaterialTheme.typography.bodyMedium, color = w.sub)
            }
            Spacer(Modifier.height(14.dp))
            Cover(vm, g.cover, g.title, Modifier.fillMaxWidth(0.72f).aspectRatio(1f).align(Alignment.CenterHorizontally).shadow(14.dp, RoundedCornerShape(24.dp)))
            Spacer(Modifier.height(22.dp))
            Kicker(g)
            Text(g.title, style = MaterialTheme.typography.headlineSmall, color = w.ink)
            val by = listOfNotNull(g.editions.firstOrNull()?.developer, g.editions.firstOrNull()?.year?.toString(), g.franchise).joinToString(" · ")
            if (by.isNotEmpty()) Text(by, style = MaterialTheme.typography.bodyMedium, color = w.sub)
            Spacer(Modifier.height(20.dp))
            g.editions.forEach { e -> EditionCard(vm, e); Spacer(Modifier.height(12.dp)) }
            Spacer(Modifier.height(30.dp))
        }
    }
}

@Composable
private fun EditionCard(vm: AppVM, e: Edition) {
    val w = LocalWarm.current
    Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(22.dp)).background(w.card).padding(18.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                Text(listOfNotNull(e.region, e.label).joinToString(" · "), style = MaterialTheme.typography.titleMedium, color = w.ink)
                if (e.serial != null) Text(e.serial, style = MaterialTheme.typography.bodySmall.copy(fontFamily = androidx.compose.ui.text.font.FontFamily.Monospace), color = w.sub)
            }
            when {
                !e.owned -> Box(Modifier.size(42.dp).clip(CircleShape).background(w.bg).clickable { vm.unwant(e) }, contentAlignment = Alignment.Center) {
                    Icon(Icons.Rounded.Favorite, "Take off the wanted list", tint = w.accent)
                }
                e.verified -> Badge("VERIFIED", w.good)
                e.discs > 0 -> Badge("RIPPED", w.region)
                else -> Badge("NOT RIPPED", w.sub)
            }
        }
        if (e.hasManual) {
            Spacer(Modifier.height(12.dp))
            Row(
                Modifier.clip(RoundedCornerShape(50)).background(w.bg).clickable { vm.openManual(e) }.padding(horizontal = 14.dp, vertical = 9.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Icon(Icons.AutoMirrored.Rounded.MenuBook, null, tint = w.ink, modifier = Modifier.size(18.dp))
                Spacer(Modifier.width(8.dp))
                Text(
                    if (e.booklet_pages > 0) "Read the booklet · ${e.booklet_pages} pages" else "Read the manual text",
                    style = MaterialTheme.typography.labelLarge, color = w.ink,
                )
            }
        }
        if (e.owned) {
            val cond = listOfNotNull(e.cond_disc?.let { "Disc ${it.lowercase()}" }, listOfNotNull(e.cond_case?.let { "Case ${it.lowercase()}" }, e.case_origin?.takeIf { it.isNotBlank() }?.lowercase()).joinToString(" · ").ifEmpty { null }, e.cond_booklet?.let { "Booklet ${it.lowercase()}" })
            if (cond.isNotEmpty()) { Spacer(Modifier.height(8.dp)); Text(cond.joinToString(" · "), style = MaterialTheme.typography.bodySmall, color = w.sub) }
        } else {
            Spacer(Modifier.height(6.dp))
            Text("Still looking for this one", style = MaterialTheme.typography.bodySmall, color = w.want)
        }
    }
}

@Composable
fun Badge(text: String, color: Color) {
    Text(text, style = MaterialTheme.typography.labelSmall, color = color, modifier = Modifier.clip(RoundedCornerShape(50)).background(color.copy(alpha = .13f)).padding(horizontal = 10.dp, vertical = 5.dp))
}

// ---------- search (online): games not in the vault yet ----------

@Composable
fun SearchSheet(vm: AppVM, onClose: () -> Unit) {
    val w = LocalWarm.current
    BackHandler(onBack = onClose)
    var q by remember { mutableStateOf("") }
    val hits by vm.hits.collectAsStateWithLifecycle()
    val searching by vm.searching.collectAsStateWithLifecycle()
    LaunchedEffect(q) { kotlinx.coroutines.delay(350); vm.search(q) }
    Surface(color = w.bg, modifier = Modifier.fillMaxSize()) {
        Column(Modifier.fillMaxSize().statusBarsPadding().padding(horizontal = 20.dp)) {
            Row(Modifier.padding(top = 14.dp), verticalAlignment = Alignment.CenterVertically) {
                Text("Find a game", style = MaterialTheme.typography.headlineSmall, color = w.ink, modifier = Modifier.weight(1f))
                IconButton(onClick = onClose) { Icon(Icons.Rounded.Close, "Close", tint = w.ink) }
            }
            Text("All PlayStation releases the vault knows. The heart puts one on your wanted list.", style = MaterialTheme.typography.bodySmall, color = w.sub)
            Spacer(Modifier.height(14.dp))
            SearchField(q, { q = it }, "Title or serial, e.g. Tarzan")
            if (searching) LinearProgressIndicator(Modifier.fillMaxWidth().padding(top = 8.dp), color = w.accent, trackColor = w.pill)
            LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(vertical = 14.dp)) {
                if (q.length >= 2 && hits.isEmpty() && !searching) item { Empty("Nothing found. Needs the vault: works at home or over your VPN.") }
                items(hits, key = { it.serial }) { h ->
                    Row(Modifier.fillMaxWidth().padding(vertical = 10.dp), verticalAlignment = Alignment.CenterVertically) {
                        Column(Modifier.weight(1f)) {
                            Text(listOfNotNull(h.region, h.serial).joinToString(" · ").uppercase(), style = MaterialTheme.typography.labelSmall, color = if (h.owned) w.good else if (h.wanted) w.want else w.region)
                            Text(h.title, style = MaterialTheme.typography.titleMedium, color = w.ink)
                        }
                        if (h.owned) Badge("IN YOUR VAULT", w.good)
                        else IconButton(onClick = { vm.toggleWanted(h) }) {
                            Icon(if (h.wanted) Icons.Rounded.Favorite else Icons.Rounded.FavoriteBorder, if (h.wanted) "Take off the wanted list" else "Put on the wanted list", tint = w.accent)
                        }
                    }
                    HorizontalDivider(color = w.pill)
                }
            }
        }
    }
}

// ---------- linking to the vault ----------

@Composable
private fun LinkScreen(vm: AppVM) {
    val w = LocalWarm.current
    val code by vm.pairCode.collectAsStateWithLifecycle()
    val err by vm.pairError.collectAsStateWithLifecycle()
    val saved by vm.address.collectAsStateWithLifecycle()
    var addr by remember { mutableStateOf(saved.removePrefix("http://")) }
    Column(Modifier.fillMaxSize().statusBarsPadding().navigationBarsPadding().imePadding().padding(24.dp).verticalScroll(rememberScrollState())) {
        Spacer(Modifier.height(30.dp))
        Box(Modifier.size(64.dp).clip(CircleShape).background(w.accent), contentAlignment = Alignment.Center) { Icon(Icons.Rounded.Album, null, tint = Color.White, modifier = Modifier.size(36.dp)) }
        Spacer(Modifier.height(20.dp))
        Text("Your PS1 Vault, in your pocket", style = MaterialTheme.typography.displaySmall, color = w.ink)
        Spacer(Modifier.height(10.dp))
        Text("Check at a market whether you already have a game, scan a case's barcode, and keep your wanted list.", style = MaterialTheme.typography.bodyMedium, color = w.sub)
        Spacer(Modifier.height(30.dp))
        if (code == null) {
            Text("Vault address", style = MaterialTheme.typography.labelLarge, color = w.ink)
            Spacer(Modifier.height(8.dp))
            Box(Modifier.fillMaxWidth().clip(RoundedCornerShape(18.dp)).background(w.pill).padding(horizontal = 18.dp, vertical = 15.dp)) {
                if (addr.isEmpty()) Text("10.0.0.105:8095", color = w.sub, style = MaterialTheme.typography.bodyMedium.copy(fontSize = 17.sp))
                BasicTextField(
                    addr, { addr = it }, singleLine = true,
                    textStyle = MaterialTheme.typography.bodyMedium.copy(color = w.ink, fontSize = 17.sp),
                    cursorBrush = SolidColor(w.accent),
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri, imeAction = ImeAction.Go),
                    keyboardActions = KeyboardActions(onGo = { vm.startPairing(addr) }),
                    modifier = Modifier.fillMaxWidth(),
                )
            }
            Text("Your phone needs to be on the same network as the NAS for this.", style = MaterialTheme.typography.bodySmall, color = w.sub, modifier = Modifier.padding(top = 8.dp))
            err?.let { Text(it, style = MaterialTheme.typography.bodyMedium, color = w.accent, modifier = Modifier.padding(top = 14.dp)) }
            Spacer(Modifier.height(24.dp))
            Button(
                onClick = { vm.startPairing(addr) }, enabled = addr.isNotBlank(),
                colors = ButtonDefaults.buttonColors(containerColor = w.accent, contentColor = Color.White),
                shape = RoundedCornerShape(50), contentPadding = PaddingValues(horizontal = 28.dp, vertical = 15.dp),
            ) { Text("Link to my vault", style = MaterialTheme.typography.labelLarge) }
        } else {
            Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(28.dp)).background(w.banner).padding(24.dp)) {
                Text("In the vault, open Play → Devices → Add device, and type:", style = MaterialTheme.typography.bodyMedium, color = w.bannerInk)
                Spacer(Modifier.height(14.dp))
                Text(code!!.chunked(3).joinToString(" "), style = MaterialTheme.typography.displaySmall.copy(fontSize = 52.sp, letterSpacing = 4.sp), color = w.bannerInk, modifier = Modifier.fillMaxWidth(), textAlign = TextAlign.Center)
                Spacer(Modifier.height(14.dp))
                Row(verticalAlignment = Alignment.CenterVertically) {
                    CircularProgressIndicator(Modifier.size(16.dp), color = w.bannerInk, strokeWidth = 2.dp)
                    Spacer(Modifier.width(10.dp))
                    Text("Waiting for the vault…", style = MaterialTheme.typography.bodySmall, color = w.bannerInk)
                }
            }
            TextButton(onClick = { vm.cancelPairing() }, modifier = Modifier.padding(top = 12.dp)) { Text("Cancel", color = w.sub) }
        }
    }
}
