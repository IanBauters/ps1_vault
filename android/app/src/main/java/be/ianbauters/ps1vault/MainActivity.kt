package be.ianbauters.ps1vault

import android.app.Application
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import coil.ImageLoader
import coil.disk.DiskCache
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        setContent { PS1Theme { AppRoot() } }
    }
}

class AppVM(app: Application) : AndroidViewModel(app) {
    val prefs = Prefs(app)
    val api = Api(prefs)
    private val store = Store(app)

    // covers come from the vault with the phone's key, and stay on the phone for the market
    val images: ImageLoader = ImageLoader.Builder(app)
        .okHttpClient(api.http)
        .diskCache { DiskCache.Builder().directory(app.cacheDir.resolve("covers")).maxSizeBytes(200L * 1024 * 1024).build() }
        .respectCacheHeaders(false)
        .crossfade(true)
        .build()

    // booklet pages: a larger cache of their own, so manuals stay readable offline
    val pages: ImageLoader = ImageLoader.Builder(app)
        .okHttpClient(api.http)
        .diskCache { DiskCache.Builder().directory(app.filesDir.resolve("manual-pages")).maxSizeBytes(1024L * 1024 * 1024).build() }
        .respectCacheHeaders(false)
        .crossfade(true)
        .build()
    private val manuals = ManualStore(app)

    /** The booklet that is open, or null. loading: still asking the vault. */
    val manual = MutableStateFlow<Manual?>(null)
    val manualLoading = MutableStateFlow(false)

    val linked = MutableStateFlow(prefs.linked)
    val collection = MutableStateFlow(store.load())
    val syncing = MutableStateFlow(false)
    val online = MutableStateFlow<Boolean?>(null)
    val message = MutableStateFlow<String?>(null)
    val vaultName = MutableStateFlow("")

    // pairing
    val address = MutableStateFlow(prefs.address)
    val pairCode = MutableStateFlow<String?>(null)
    val pairError = MutableStateFlow<String?>(null)
    private var pairJob: Job? = null

    // online search for games not in the vault yet
    val hits = MutableStateFlow<List<SearchHit>>(emptyList())
    val searching = MutableStateFlow(false)

    init { if (prefs.linked) refresh() }

    fun coverUrl(path: String?) = path?.let { api.url(it) }

    fun refresh() {
        if (syncing.value) return
        viewModelScope.launch {
            syncing.value = true
            try {
                val c = api.collection()
                collection.value = c
                store.save(c)
                online.value = true
                if (vaultName.value.isEmpty()) vaultName.value = runCatching { api.hello() }.getOrDefault("")
            } catch (e: VaultError) {
                online.value = false
                if (e.status == 401) unlink(e.message) // removed in the vault
            } finally {
                syncing.value = false
            }
        }
    }

    fun startPairing(addr: String) {
        var a = addr.trim().trimEnd('/')
        if (a.isEmpty()) return
        if (!a.startsWith("http://") && !a.startsWith("https://")) a = "http://$a"
        prefs.address = a
        address.value = a
        pairError.value = null
        pairJob?.cancel()
        pairJob = viewModelScope.launch {
            while (isActive) {
                try {
                    val (id, secret, code) = api.pairStart()
                    pairCode.value = code
                    repeat(200) {
                        delay(3000)
                        val key = api.pairPoll(id, secret)
                        if (key != null) {
                            prefs.key = key
                            pairCode.value = null
                            linked.value = true
                            refresh()
                            return@launch
                        }
                    }
                } catch (e: VaultError) {
                    if (e.status == 410 || e.status == 403) continue // a fresh code
                    pairCode.value = null
                    pairError.value = e.message
                    return@launch
                }
            }
        }
    }

    /** Opens a booklet: the copy on the phone at once, then the vault's version, and keeps all pages for offline use. */
    fun openManual(e: Edition) {
        manual.value = manuals.load(e.id) ?: Manual(editionId = e.id, title = e.title, serial = e.serial)
        viewModelScope.launch {
            manualLoading.value = true
            try {
                val m = api.manual(e.id)
                manuals.save(m)
                if (manual.value?.editionId == e.id) manual.value = m
                online.value = true
                // fetch every page into the cache now, so the whole booklet works without the vault
                m.pages.mapNotNull { it.image }.forEach { path ->
                    pages.enqueue(coil.request.ImageRequest.Builder(getApplication()).data(api.url(path)).build())
                }
            } catch (x: VaultError) {
                if (manual.value?.pages.isNullOrEmpty()) message.value = if (x.status == 0) "This booklet isn't on the phone yet: open it once at home" else x.message
            } finally {
                manualLoading.value = false
            }
        }
    }

    fun closeManual() { manual.value = null }

    fun cancelPairing() { pairJob?.cancel(); pairCode.value = null }

    fun unlink(reason: String? = null) {
        prefs.key = null
        store.clear()
        manuals.clear()
        collection.value = Collection()
        linked.value = false
        pairError.value = reason
    }

    fun search(q: String) {
        viewModelScope.launch {
            if (q.trim().length < 2) { hits.value = emptyList(); return@launch }
            searching.value = true
            try { hits.value = api.search(q) ; online.value = true }
            catch (e: VaultError) { message.value = e.message; online.value = false }
            finally { searching.value = false }
        }
    }

    /** The heart on a search result: on the wanted list, or off it again. */
    fun toggleWanted(hit: SearchHit) {
        viewModelScope.launch {
            try {
                if (hit.wanted && hit.editionId != null) api.unwant(hit.editionId) else if (!hit.owned) api.want(hit)
                hits.value = hits.value.map { if (it.serial == hit.serial) it.copy(wanted = !hit.wanted) else it }
                refresh()
            } catch (e: VaultError) { message.value = if (e.status == 0) "The heart needs the vault: try again at home" else e.message }
        }
    }

    /** "I have this": the vault learns the barcode, and the case is recognised from now on. */
    fun teachBarcode(e: Edition, code: String, done: () -> Unit) {
        viewModelScope.launch {
            try {
                api.addBarcode(e.id, code)
                // straight away on the phone too, also before the next update
                collection.value = collection.value.copy(editions = collection.value.editions.map { if (it.id == e.id) it.copy(barcodes = (it.barcodes + code).distinct()) else it })
                message.value = "Remembered: this case is ${e.title} from now on"
                done()
                refresh()
            } catch (x: VaultError) { message.value = if (x.status == 0) "Teaching a barcode needs the vault: try again at home" else x.message }
        }
    }

    /** The heart on a wanted edition in the library: off the list. */
    fun unwant(e: Edition) {
        viewModelScope.launch {
            try { api.unwant(e.id); refresh() }
            catch (x: VaultError) { message.value = if (x.status == 0) "The heart needs the vault: try again at home" else x.message }
        }
    }
}
