package app.bergwork.projects

// Refresh-Token der Microsoft-Anmeldung dauerhaft und verschlüsselt (src-tauri/src/mobile.rs, `AndroidKeystore`):
// ein AES-256-GCM-Schlüssel liegt nur im Android-Keystore (verlässt das Gerät nie, nicht exportierbar), die
// verschlüsselten Werte stehen in den privaten Einstellungen der App. Wie MSAL für Android, ohne zusätzliche Bibliothek.
// Geht der Schlüssel verloren (z. B. Gerät zurückgesetzt), liefert `get` nichts – dann meldet man sich neu an.
//
// Außerdem: Kennung einer angetippten Benachrichtigung (`takeTapped`, src-tauri/src/mobile.rs `notify_take`) und
// Systemleisten passend zum Design der Seite (`setSystemBars`, `system_bars`).

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.os.Handler
import android.os.Looper
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import android.webkit.WebView
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

@InvokeArg
class KeyArgs {
  var key: String = ""
  var value: String? = null
}

@InvokeArg
class BarsArgs {
  var light: Boolean = false
  var color: String = "#0e0e0d"
}

// `activity` nur an Plugin weiterreichen, nie selbst festhalten: Tauri erzeugt das Plugin einmal je Prozess mit der
// ersten Activity. Nach dem Neuerzeugen der Activity ist die zerstört, die Leisten färbten dann ein totes Fenster (#386).
// Aktuelle Activity: `MainActivity.aktuelle()`; Einstellungen am App-Kontext.
@TauriPlugin
class KeystorePlugin(activity: Activity) : Plugin(activity) {
  private val app: Context = activity.applicationContext
  private val prefs by lazy { app.getSharedPreferences(PREFS, Context.MODE_PRIVATE) }

  private fun secretKey(): SecretKey {
    val ks = KeyStore.getInstance(KEYSTORE).apply { load(null) }
    (ks.getKey(ALIAS, null) as? SecretKey)?.let { return it }
    val gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE)
    gen.init(
      KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
        .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
        .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
        .setKeySize(256)
        .build()
    )
    return gen.generateKey()
  }

  private fun encrypt(plain: String): String {
    val cipher = Cipher.getInstance(TRANSFORM)
    cipher.init(Cipher.ENCRYPT_MODE, secretKey())
    val out = cipher.iv + cipher.doFinal(plain.toByteArray(Charsets.UTF_8))
    return Base64.encodeToString(out, Base64.NO_WRAP)
  }

  private fun decrypt(stored: String): String {
    val raw = Base64.decode(stored, Base64.NO_WRAP)
    val cipher = Cipher.getInstance(TRANSFORM)
    cipher.init(Cipher.DECRYPT_MODE, secretKey(), GCMParameterSpec(128, raw, 0, IV_BYTES))
    return String(cipher.doFinal(raw, IV_BYTES, raw.size - IV_BYTES), Charsets.UTF_8)
  }

  // tauri-plugin-notification öffnet die Activity beim Antippen mit der Kennung als Extra „NotificationId“. Sein
  // Ereignis an die Seite ginge beim Kaltstart verloren (die Seite lauscht noch nicht) – deshalb hier merken, bis die
  // Seite sie beim Start bzw. beim Zurückkehren abholt (src/platform/notify.ts `openTapped`).
  private var tapped: Int? = null

  override fun load(webView: WebView) {
    super.load(webView)
    Downloads.migrate(app)
    remember(MainActivity.aktuelle()?.intent)
  }

  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    remember(intent)
  }

  private fun remember(intent: Intent?) {
    if (intent == null || intent.action != Intent.ACTION_MAIN) return
    val id = intent.getIntExtra(TAPPED_EXTRA, Int.MIN_VALUE)
    if (id != Int.MIN_VALUE) tapped = id
  }

  @Command
  fun saveDownload(invoke: Invoke) = Downloads.save(app, invoke)

  @Command
  fun openDownload(invoke: Invoke) = Downloads.open(invoke)

  @Command
  fun takeTapped(invoke: Invoke) {
    val ret = JSObject()
    tapped?.let { ret.put("id", it) }
    tapped = null
    invoke.resolve(ret)
  }

  // Helles Design: dunkle Symbole in Status- und Navigationsleiste, Grund wie die Seite (MainActivity startet dunkel).
  // Gemerkt in MainActivity: eine neu erzeugte Activity setzt sie selbst wieder.
  @Command
  fun setSystemBars(invoke: Invoke) {
    val args = invoke.parseArgs(BarsArgs::class.java)
    val color = try { Color.parseColor(args.color) } catch (e: IllegalArgumentException) { if (args.light) Color.WHITE else Color.rgb(14, 14, 13) }
    val leisten = MainActivity.Leisten(args.light, color)
    MainActivity.leisten = leisten
    Handler(Looper.getMainLooper()).post { MainActivity.aktuelle()?.leistenAnwenden(leisten) }
    invoke.resolve(JSObject())
  }

  @Command
  fun get(invoke: Invoke) {
    val args = invoke.parseArgs(KeyArgs::class.java)
    val ret = JSObject()
    val stored = prefs.getString(args.key, null)
    if (stored != null) {
      try {
        ret.put("value", decrypt(stored))
      } catch (e: Exception) {
        // Schlüssel weg oder Wert beschädigt: wie „nicht angemeldet“
        prefs.edit().remove(args.key).apply()
      }
    }
    invoke.resolve(ret)
  }

  @Command
  fun set(invoke: Invoke) {
    val args = invoke.parseArgs(KeyArgs::class.java)
    try {
      prefs.edit().putString(args.key, encrypt(args.value ?: "")).commit()
      invoke.resolve(JSObject())
    } catch (e: Exception) {
      invoke.reject("Keystore: ${e.message}")
    }
  }

  @Command
  fun delete(invoke: Invoke) {
    val args = invoke.parseArgs(KeyArgs::class.java)
    prefs.edit().remove(args.key).commit()
    invoke.resolve(JSObject())
  }

  companion object {
    private const val KEYSTORE = "AndroidKeyStore"
    private const val ALIAS = "bergwork-projects-tokens"
    private const val PREFS = "bergwork-projects-tokens"
    private const val TRANSFORM = "AES/GCM/NoPadding"
    private const val IV_BYTES = 12
    private const val TAPPED_EXTRA = "NotificationId"
  }
}
