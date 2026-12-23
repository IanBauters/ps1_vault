// The vault connection, the collection kept on the phone, and the wanted list.
package be.ianbauters.ps1vault

import android.content.Context
import android.os.Build
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.io.File
import java.io.IOException
import java.util.concurrent.TimeUnit

@Serializable
data class Edition(
    val id: Int,
    val game_id: Int,
    val title: String,
    val franchise: String? = null,
    val developer: String? = null,
    val year: Int? = null,
    val label: String? = null,
    val region: String? = null,
    val languages: String? = null,
    val serial: String? = null,
    val barcode: String? = null,
    val owned: Boolean = true,
    val cond_disc: String? = null,
    val cond_case: String? = null,
    val cond_booklet: String? = null,
    val case_origin: String? = null,
    val discs: Int = 0,
    val verified: Boolean = false,
    val cover: String? = null,
    val barcodes: List<String> = emptyList(),
    val booklet_pages: Int = 0,
    val manual_updated: String? = null,
)

/** True when the edition has a booklet to read on the phone: scanned pages, reader text, or both. */
val Edition.hasManual get() = booklet_pages > 0 || manual_updated != null

@Serializable
data class ManualPage(
    val page: Int,
    val image: String? = null,
    val thumb: String? = null,
    val width: Int = 0,
    val height: Int = 0,
    val title: String = "",
    val text: String = "",
)

@Serializable
data class Manual(
    val editionId: Int,
    val title: String = "",
    val serial: String? = null,
    val intro: String = "",
    val hasText: Boolean = false,
    val updated: String? = null,
    val pages: List<ManualPage> = emptyList(),
)

@Serializable
data class Collection(val updated: String = "", val editions: List<Edition> = emptyList())

@Serializable
data class SearchHit(
    val serial: String,
    val title: String,
    val region: String? = null,
    val editionId: Int? = null,
    val owned: Boolean = false,
    val wanted: Boolean = false,
)

class VaultError(message: String, val status: Int = 0) : IOException(message)

val json = Json { ignoreUnknownKeys = true; coerceInputValues = true }

/** Address and key, kept privately by the app. */
class Prefs(context: Context) {
    private val p = context.getSharedPreferences("vault", Context.MODE_PRIVATE)
    var address: String
        get() = p.getString("address", "") ?: ""
        set(v) = p.edit().putString("address", v).apply()
    var key: String?
        get() = p.getString("key", null)
        set(v) = p.edit().putString("key", v).apply()
    val linked get() = address.isNotBlank() && !key.isNullOrBlank()
}

class Api(private val prefs: Prefs) {
    val http: OkHttpClient = OkHttpClient.Builder()
        .connectTimeout(6, TimeUnit.SECONDS)
        .readTimeout(30, TimeUnit.SECONDS)
        .addInterceptor { chain ->
            // the key goes only to the vault, never anywhere else
            val req = chain.request()
            val base = prefs.address
            val key = prefs.key
            if (key != null && base.isNotBlank() && req.url.toString().startsWith(base)) {
                chain.proceed(req.newBuilder().header("Authorization", "Bearer $key").build())
            } else chain.proceed(req)
        }
        .build()

    fun url(path: String) = prefs.address.trimEnd('/') + path

    private suspend fun call(method: String, path: String, body: String? = null): String = withContext(Dispatchers.IO) {
        val rb = if (method == "GET" || (method == "DELETE" && body == null)) null
            else (body ?: "{}").toRequestBody("application/json".toMediaType())
        val req = Request.Builder().url(url(path)).method(method, rb).build()
        val resp = try { http.newCall(req).execute() } catch (e: Exception) { throw VaultError("Can't reach the vault", 0) }
        resp.use {
            val text = it.body?.string() ?: ""
            if (it.code == 401) {
                val revoked = runCatching { json.parseToJsonElement(text).jsonObject["code"]?.jsonPrimitive?.content == "revoked" }.getOrDefault(false)
                throw VaultError(if (revoked) "This phone was removed from the vault" else "The vault doesn't know this phone yet", 401)
            }
            if (it.code >= 400) {
                val msg = runCatching { json.parseToJsonElement(text).jsonObject["error"]?.jsonPrimitive?.content }.getOrNull()
                throw VaultError(msg ?: "The vault answered ${it.code}", it.code)
            }
            text
        }
    }

    suspend fun pairStart(): Triple<String, String, String> {
        val name = listOfNotNull(Build.MANUFACTURER.replaceFirstChar { it.uppercase() }, Build.MODEL).joinToString(" ")
        val o = json.parseToJsonElement(call("POST", "/api/pair/start", """{"name":${quote(name)},"kind":"phone"}""")).jsonObject
        return Triple(o.str("id"), o.str("secret"), o.str("code"))
    }

    /** null while waiting, the key once the code is typed in the vault. */
    suspend fun pairPoll(id: String, secret: String): String? {
        val o = json.parseToJsonElement(call("GET", "/api/pair/$id?secret=${java.net.URLEncoder.encode(secret, "UTF-8")}")).jsonObject
        return when (o["status"]?.jsonPrimitive?.content) {
            "done" -> o.str("key")
            "expired" -> throw VaultError("expired", 410)
            else -> null
        }
    }

    suspend fun hello(): String = json.parseToJsonElement(call("GET", "/api/app/hello")).jsonObject["name"]?.jsonPrimitive?.content ?: ""
    suspend fun collection(): Collection = json.decodeFromString(call("GET", "/api/collection"))
    suspend fun search(q: String): List<SearchHit> = json.decodeFromString(call("GET", "/api/phone/search?q=${java.net.URLEncoder.encode(q, "UTF-8")}"))

    suspend fun want(hit: SearchHit): Int {
        val body = """{"serial":${quote(hit.serial)},"title":${quote(hit.title)},"region":${quote(hit.region ?: "")}}"""
        return json.parseToJsonElement(call("POST", "/api/phone/wanted", body)).jsonObject["editionId"]?.jsonPrimitive?.intOrNull ?: 0
    }

    suspend fun unwant(editionId: Int) { call("DELETE", "/api/phone/wanted/$editionId") }

    /** "I have this": teaches the vault this case's barcode. */
    suspend fun manual(editionId: Int): Manual = json.decodeFromString(call("GET", "/api/phone/manual/$editionId"))

    suspend fun addBarcode(editionId: Int, code: String) { call("POST", "/api/phone/barcode", "{\"editionId\":$editionId,\"barcode\":${quote(code)}}") }

    private fun quote(s: String) = json.encodeToString(kotlinx.serialization.json.JsonPrimitive.serializer(), kotlinx.serialization.json.JsonPrimitive(s))
    private fun JsonObject.str(k: String) = this[k]?.jsonPrimitive?.content ?: throw VaultError("Unexpected answer from the vault")
}

/** The collection on the phone: works at a market without signal, refreshed whenever the vault answers. */
class Store(context: Context) {
    private val file = File(context.filesDir, "collection.json")
    fun load(): Collection = runCatching { json.decodeFromString<Collection>(file.readText()) }.getOrDefault(Collection())
    fun save(c: Collection) = runCatching { file.writeText(json.encodeToString(Collection.serializer(), c)) }
    fun clear() = file.delete()
}

/** Booklets kept on the phone, so they open without the vault. */
class ManualStore(context: Context) {
    private val dir = File(context.filesDir, "manuals").apply { mkdirs() }
    fun load(id: Int): Manual? = runCatching { json.decodeFromString<Manual>(File(dir, "$id.json").readText()) }.getOrNull()
    fun save(m: Manual) = runCatching { File(dir, "${m.editionId}.json").writeText(json.encodeToString(Manual.serializer(), m)) }
    fun clear() = dir.listFiles()?.forEach { it.delete() }
}

/** One game with its editions, the way the library shows it. */
data class Game(val id: Int, val title: String, val franchise: String, val editions: List<Edition>) {
    val owned get() = editions.any { it.owned }
    val wanted get() = editions.any { !it.owned }
    val verified get() = editions.any { it.owned && it.verified }
    val cover get() = editions.firstOrNull { it.owned && it.cover != null }?.cover ?: editions.firstOrNull { it.cover != null }?.cover
    val regions get() = editions.mapNotNull { it.region }.distinct()
}

fun group(c: Collection): List<Game> = c.editions.groupBy { it.game_id }.map { (id, eds) ->
    Game(id, eds.first().title, eds.first().franchise ?: "Disney", eds)
}.sortedBy { it.title.lowercase().removePrefix("disney's ").removePrefix("disney ") }

/** Does this edition carry this barcode (its main one or any other country's)? */
fun Edition.hasBarcode(code: String) = sameBarcode(barcode, code) || barcodes.any { sameBarcode(it, code) }

/** A case's barcode, compared without spaces or a leading zero (EAN-13 vs UPC-A). */
fun sameBarcode(a: String?, b: String?): Boolean {
    if (a.isNullOrBlank() || b.isNullOrBlank()) return false
    val x = a.filter { it.isDigit() }.trimStart('0')
    val y = b.filter { it.isDigit() }.trimStart('0')
    return x.isNotEmpty() && x == y
}
