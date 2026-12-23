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
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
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
/** Encrypts the vault key with a key that stays in the phone's Android Keystore. */
object KeyBox {
    private const val ALIAS = "ps1vault-key"
    private fun secret(): SecretKey {
        val ks = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (ks.getKey(ALIAS, null) as? SecretKey)?.let { return it }
        val gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        gen.init(
            KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .build()
        )
        return gen.generateKey()
    }
    fun seal(text: String): String {
        val c = Cipher.getInstance("AES/GCM/NoPadding")
        c.init(Cipher.ENCRYPT_MODE, secret())
        val out = c.doFinal(text.toByteArray())
        return Base64.encodeToString(c.iv, Base64.NO_WRAP) + ":" + Base64.encodeToString(out, Base64.NO_WRAP)
    }
    fun open(sealed: String): String? = try {
        val (iv, data) = sealed.split(":", limit = 2)
        val c = Cipher.getInstance("AES/GCM/NoPadding")
        c.init(Cipher.DECRYPT_MODE, secret(), GCMParameterSpec(128, Base64.decode(iv, Base64.NO_WRAP)))
        String(c.doFinal(Base64.decode(data, Base64.NO_WRAP)))
    } catch (e: Exception) {
        null
    }
}

class Prefs(context: Context) {
    private val p = context.getSharedPreferences("vault", Context.MODE_PRIVATE)
    var address: String
        get() = p.getString("address", "") ?: ""
        set(v) = p.edit().putString("address", v).apply()
    @Volatile private var cached: String? = null
    var key: String?
        get() {
            cached?.let { return it }
            // a key from an older version, kept as plain text: encrypt it once
            p.getString("key", null)?.let { plain ->
                p.edit().putString("key_sealed", KeyBox.seal(plain)).remove("key").apply()
                cached = plain
                return plain
            }
            cached = p.getString("key_sealed", null)?.let { KeyBox.open(it) }
            return cached
        }
        set(v) {
            cached = v
            if (v == null) p.edit().remove("key_sealed").remove("key").apply()
            else p.edit().putString("key_sealed", KeyBox.seal(v)).remove("key").apply()
        }
    val linked get() = address.isNotBlank() && !key.isNullOrBlank()
}

/** A home-network address: the vault key may go there without HTTPS. */
fun homeHost(host: String): Boolean {
    val h = host.lowercase()
    if (h == "localhost" || h.endsWith(".local") || h.endsWith(".lan") || h.endsWith(".home.arpa")) return true
    if (!h.contains('.') && !h.contains(':')) return true // a plain name such as "nas"
    val p = h.split('.').mapNotNull { it.toIntOrNull() }
    if (p.size == 4) {
        return p[0] == 10 || p[0] == 127 || (p[0] == 172 && p[1] in 16..31) || (p[0] == 192 && p[1] == 168) || (p[0] == 169 && p[1] == 254) || (p[0] == 100 && p[1] in 64..127)
    }
    return h.startsWith("fd") || h.startsWith("fc") || h.startsWith("fe80") || h.startsWith("[fd") || h.startsWith("[fe80")
}

class Api(private val prefs: Prefs) {
    val http: OkHttpClient = OkHttpClient.Builder()
        .connectTimeout(6, TimeUnit.SECONDS)
        .readTimeout(30, TimeUnit.SECONDS)
        .addInterceptor { chain ->
            // the key goes only to the vault, never anywhere else
            val req = chain.request()
            val base = prefs.address.toHttpUrlOrNull()
            val toVault = base != null && req.url.scheme == base.scheme && req.url.host == base.host && req.url.port == base.port
            val key = if (toVault) prefs.key else null
            if (key != null) {
                // outside the home network the key only travels over HTTPS
                if (!req.url.isHttps && !homeHost(req.url.host)) throw IOException("This vault address is outside your home network. Use an https:// address.")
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
