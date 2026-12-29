package app.bergwork.projects

import android.content.Intent
import android.content.res.Configuration
import android.graphics.Color
import android.os.Bundle
import android.view.View
import android.view.ViewGroup
import android.webkit.WebView
import androidx.activity.SystemBarStyle
import androidx.activity.result.contract.ActivityResultContracts
import androidx.activity.enableEdgeToEdge
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import java.lang.ref.WeakReference

class MainActivity : TauriActivity() {
  val downloadPermission = registerForActivityResult(ActivityResultContracts.RequestPermission()) {
    Downloads.permissionResult(it)
  }

  override fun onCreate(savedInstanceState: Bundle?) {
    // Systemleisten mit heller Schrift über dem dunklen App-Grund
    enableEdgeToEdge(SystemBarStyle.dark(Color.TRANSPARENT), SystemBarStyle.dark(Color.TRANSPARENT))
    // Plugins entstehen nur einmal je Prozess (Tauri reicht ihnen die erste Activity); erzeugt Android die Activity neu
    // (z. B. geänderte Asset-Pfade, nicht in `configChanges`), finden sie die aktuelle hier (#386).
    // Vor super.onCreate: KeystorePlugin.load braucht schon den Start-Intent (angetippte Erinnerung)
    aktuell = WeakReference(this)
    super.onCreate(savedInstanceState)
    // Systemleisten nativ freihalten statt über env(safe-area-inset-*): Android-Webviews melden diese Werte je nach
    // Version verschieden (Chrome 124 oben ja, unten nie; mit eigenem Inset-Listener gar nicht) – die Reiterleiste lag
    // unter den Systemknöpfen. So bleibt die Seite in jeder Version gleich: oben Statusleiste und Aussparung, unten
    // Navigations-/Gestenleiste bzw. Tastatur (die Seite wird kleiner, wie `interactive-widget=resizes-content`).
    val root = findViewById<View>(android.R.id.content)
    root.setBackgroundColor(Color.rgb(14, 14, 13)) // --ui-bg-view (dunkel), sichtbar unter den Systemleisten
    ViewCompat.setOnApplyWindowInsetsListener(root) { v, insets ->
      val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
      val ime = insets.getInsets(WindowInsetsCompat.Type.ime())
      v.setPadding(bars.left, bars.top, bars.right, maxOf(bars.bottom, ime.bottom))
      WindowInsetsCompat.CONSUMED
    }
    // Neu erzeugt: zuletzt von der Seite gewünschte Leisten wieder anwenden (sonst dunkel bis zum nächsten Designwechsel)
    leisten?.let { leistenAnwenden(it) }
  }

  // Schriftgröße ohne Neuerzeugen (`fontScale` in configChanges, #393): WebView übernimmt sie nur beim Anlegen
  // (AwSettings.updateFontScaleLocked), darum hier nachziehen wie Chromium selbst (Prozent, abgeschnitten). Die Dichte
  // übernimmt WebView von sich aus (onDIPScaleChanged).
  private var webView: WeakReference<WebView>? = null

  override fun onWebViewCreate(webView: WebView) {
    super.onWebViewCreate(webView)
    this.webView = WeakReference(webView)
  }

  override fun onConfigurationChanged(newConfig: Configuration) {
    super.onConfigurationChanged(newConfig)
    val settings = webView?.get()?.settings ?: return
    val zoom = (newConfig.fontScale * 100).toInt()
    if (settings.textZoom != zoom) settings.textZoom = zoom
  }

  override fun onDestroy() {
    if (aktuell?.get() === this) aktuell = null
    // super zuerst: WryActivity liest dabei noch die Kennung der WebView (Rust.onWebviewDestroy)
    super.onDestroy()
    // Eigene WebView mit beenden (#400): Erzeugt Android die Activity neu, legt wry für die neue eine neue WebView an,
    // ruft für die alte aber nie destroy(). Ihre Seite liefe unsichtbar weiter, mit demselben Webview-Namen und damit
    // denselben Rust-Befehlen: zwei Fassungen schrieben in Zustand und Journal. Noch unterwegs befindliche Aufträge an
    // die alte Ansicht (eval, Hintergrundfarbe) laufen bei einer zerstörten WebView ins Leere, ohne Ausnahme.
    webView?.get()?.let { alt ->
      webView = null
      (alt.parent as? ViewGroup)?.removeView(alt)
      alt.stopLoading()
      alt.destroy()
    }
  }

  /** Status- und Navigationsleiste: Symbolfarbe und Grund unter den Leisten (nur im UI-Thread) */
  fun leistenAnwenden(l: Leisten) {
    val bars = WindowCompat.getInsetsController(window, window.decorView)
    bars.isAppearanceLightStatusBars = l.light
    bars.isAppearanceLightNavigationBars = l.light
    findViewById<View>(android.R.id.content).setBackgroundColor(l.color)
  }

  data class Leisten(val light: Boolean, val color: Int)

  companion object {
    @Volatile
    private var aktuell: WeakReference<MainActivity>? = null

    /** Zuletzt gewünschte Leisten (KeystorePlugin `setSystemBars`), überdauern das Neuerzeugen der Activity */
    @Volatile
    var leisten: Leisten? = null

    /** Die lebende Activity, null zwischen Zerstören und Neuerzeugen */
    fun aktuelle(): MainActivity? = aktuell?.get()?.takeUnless { it.isFinishing || it.isDestroyed }
  }

  // Kommt ein neuer Intent (z. B. Antippen einer Benachrichtigung), soll `intent` ihn liefern: Hatte Android den
  // Prozess beendet, erzeugt es die Activity mit dem alten Start-Intent neu und reicht den neuen hier nach – bevor die
  // Plugins geladen sind. KeystorePlugin.load liest dann `intent` der aktuellen Activity (Kennung der angetippten Meldung).
  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    setIntent(intent)
  }
}
