package app.bergwork.pdf

import android.content.Intent
import android.content.res.Configuration
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.drawable.ColorDrawable
import android.os.Bundle
import android.view.View
import android.view.ViewGroup
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.activity.OnBackPressedCallback
import androidx.activity.SystemBarStyle
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.ActivityResult
import androidx.activity.result.ActivityResultLauncher
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.graphics.ColorUtils
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import java.lang.ref.WeakReference

// Tauri 2.11 lädt Plugins einmal je Prozess und gibt ihnen die erste Activity samt deren Ergebnis-Launchern. Erzeugt
// Android die Activity neu, während der Prozess lebt (geänderte Schriftgröße, im Hintergrund verworfen), zeigen beide
// auf die zerstörte Activity (interne Notiz pdf-android-activity-recreated). Deshalb hier:
// - `aktuelle()`: die lebende Activity für DocumentsPlugin (Muster von berg:work Projects, #386);
// - ein eigener Launcher für „Speichern unter“, in jeder Activity neu registriert; das Ergebnis geht an den Rückruf im
//   Begleitobjekt, kommt also auch an, wenn die Activity während des Android-Dialogs neu erzeugt wurde;
// - beim Zerstören wird die WebView der Activity abgeräumt. Sonst lebt die alte Seite weiter, hält die Schreibsperre
//   des PDF-Entwurfs (Web Locks), und die neue Seite zeigt „Read-only: … owned by another tab“.
class MainActivity : TauriActivity() {
  private lateinit var createDocument: ActivityResultLauncher<Intent>
  private var webView: WeakReference<WebView>? = null

  override fun onWebViewCreate(webView: WebView) {
    super.onWebViewCreate(webView)
    this.webView = WeakReference(webView)
    webView.addJavascriptInterface(SeitenBruecke(), "BergworkActivity")
  }

  // Zurück-Taste: Die Seite schließt eine Ebene je Druck oder fragt nach ungespeicherten Änderungen (web/src/
  // android-back.ts). Ist nichts offen, geht die App in den Hintergrund wie bei Android 12+ üblich. Antwortet die Seite
  // nicht oder mit einem Fehler, ebenso: nie beenden, der Entwurf bleibt. Hier statt über Tauris Ereignis
  // „back-button“, weil dessen Rückruf an der ersten Activity hängt und nach dem Neuerzeugen nicht mehr kommt.
  private val zurueck = object : OnBackPressedCallback(true) {
    override fun handleOnBackPressed() {
      val seite = webView?.get()
      if (seite == null || isDestroyed) {
        moveTaskToBack(true)
        return
      }
      var offen = true
      val beantworten = { benutzt: Boolean ->
        if (offen) {
          offen = false
          if (!benutzt && !isDestroyed) moveTaskToBack(true)
        }
      }
      // Je Druck gilt nur die erste Entscheidung. Nach der Frist tut auch die Seite nichts mehr, sonst schlösse sie noch
      // eine Ebene, wenn die App schon im Hintergrund ist.
      val frist = System.currentTimeMillis() + 800
      seite.evaluateJavascript("Boolean(globalThis.__bergworkBack && __bergworkBack($frist))") { beantworten(it == "true") }
      seite.postDelayed({ beantworten(false) }, 1000)
    }
  }

  private inner class SeitenBruecke {
    /** Der Editor nimmt die Zurück-Taste an. Neu anmelden: der zuletzt angemeldete Rückruf gilt, Tauris kam später. */
    @JavascriptInterface
    fun backReady() = runOnUiThread {
      if (isDestroyed) return@runOnUiThread
      zurueck.remove()
      onBackPressedDispatcher.addCallback(this@MainActivity, zurueck)
      android.util.Log.i("bergwork", "backReady: Zurück-Taste geht an die Seite")
    }

    @JavascriptInterface
    fun setSystemBars(top: Int, work: Int) = runOnUiThread {
      if (aktuelle() !== this@MainActivity) return@runOnUiThread
      val oben = ColorUtils.setAlphaComponent(top, 255)
      val grund = ColorUtils.setAlphaComponent(work, 255)
      leistenAnwenden(oben, grund)
      getPreferences(MODE_PRIVATE).edit().putInt("status", oben).putInt("navigation", grund).apply()
    }

    /** „Don't save“ im Dialog des Editors */
    @JavascriptInterface
    fun leave() = runOnUiThread { if (!isDestroyed) moveTaskToBack(true) }
  }

  // Schriftgröße ohne Neuerzeugen (fontScale steht in configChanges): der Seite den neuen Zoom geben, wie Projects
  override fun onConfigurationChanged(newConfig: Configuration) {
    super.onConfigurationChanged(newConfig)
    val settings = webView?.get()?.settings ?: return
    val zoom = (newConfig.fontScale * 100).toInt()
    if (settings.textZoom != zoom) settings.textZoom = zoom
  }

  override fun onCreate(savedInstanceState: Bundle?) {
    aktuell = WeakReference(this)
    // Vor STARTED registrieren (Pflicht von registerForActivityResult); dieselbe Reihenfolge in jeder Activity, damit
    // ein offenes Ergebnis nach dem Neuerzeugen hier ankommt
    createDocument = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
      val callback = speichernRueckruf
      speichernRueckruf = null
      if (callback != null) callback(result) else ohneAuftrag(result)
    }
    super.onCreate(savedInstanceState)
    onBackPressedDispatcher.addCallback(this, zurueck)
    // Systemleisten nativ freihalten statt über env(safe-area-inset-*), wie berg:work Projects: Android-Webviews melden
    // diese Werte je nach Version verschieden. Oben Statusleiste und Aussparung, unten Navigations-/Gestenleiste bzw.
    // Tastatur (die Seite wird kleiner).
    val root = findViewById<View>(android.R.id.content)
    // Bis zur ersten Meldung der Seite die letzten Farben verwenden, beim ersten Start den Fenstergrund.
    val grund = android.util.TypedValue()
    theme.resolveAttribute(android.R.attr.colorBackground, grund, true)
    val fenster = ColorUtils.setAlphaComponent(grund.data, 255)
    val prefs = getPreferences(MODE_PRIVATE)
    leistenAnwenden(prefs.getInt("status", fenster), prefs.getInt("navigation", fenster))
    ViewCompat.setOnApplyWindowInsetsListener(root) { v, insets ->
      val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
      val ime = insets.getInsets(WindowInsetsCompat.Type.ime())
      v.setPadding(bars.left, bars.top, bars.right, maxOf(bars.bottom, ime.bottom))
      WindowInsetsCompat.CONSUMED
    }
  }

  private fun leistenAnwenden(oben: Int, grund: Int) {
    val root = findViewById<View>(android.R.id.content)
    // Nur der obere Rand setzt die Titelleiste fort. Auch seitliche Aussparungen und die Navigation
    // im Querformat bekommen die Arbeitsfläche. Die Höhe folgt den aktuellen Insets.
    root.background = object : ColorDrawable(grund) {
      private val pinsel = Paint().apply { color = oben }
      override fun draw(canvas: Canvas) {
        super.draw(canvas)
        canvas.drawRect(0f, 0f, bounds.right.toFloat(), root.paddingTop.toFloat(), pinsel)
      }
    }
    // Android 7 kennt noch keine dunklen Navigationstasten. Nur dort braucht es auf hellem Grund eine Tönung.
    fun stil(farbe: Int) = if (ColorUtils.calculateContrast(Color.BLACK, farbe) > ColorUtils.calculateContrast(Color.WHITE, farbe))
      SystemBarStyle.light(Color.TRANSPARENT, ColorUtils.setAlphaComponent(Color.BLACK, 128))
    else SystemBarStyle.dark(Color.TRANSPARENT)
    enableEdgeToEdge(stil(oben), stil(grund))
  }

  /** „Speichern unter“: Android-Dialog; `callback` bekommt das Ergebnis, auch in einer neu erzeugten Activity */
  fun dokumentAnlegen(intent: Intent, callback: (ActivityResult) -> Unit) {
    check(speichernRueckruf == null) { "Document picker already open" }
    speichernRueckruf = callback
    try {
      createDocument.launch(intent)
    } catch (e: Exception) {
      speichernRueckruf = null
      throw e
    }
  }

  // Ergebnis von „Speichern unter“ in einem neuen Prozess: Android hatte die App während des Dialogs beendet. Die vor dem
  // Dialog gesicherten Bytes schreiben (PendingSave); geht das nicht, die eben angelegte leere Datei entfernen und es sagen.
  private fun ohneAuftrag(result: ActivityResult) {
    val app = applicationContext
    val pending = PendingSave(java.io.File(app.noBackupFilesDir, "pdf-save-pending"))
    val uri = result.data?.data
    if (result.resultCode != RESULT_OK || uri == null) return pending.clear()
    val de = java.util.Locale.getDefault().language == "de"
    Thread {
      val outcome = pending.complete(uriTarget(app, uri), java.io.File(app.noBackupFilesDir, "pdf-recovery")) {
        android.provider.DocumentsContract.deleteDocument(app.contentResolver, uri)
      }
      val text = if (outcome == PendingSave.Outcome.Saved) {
        if (de) "Gespeichert. Android hatte die App während „Speichern unter“ beendet." else "Saved. Android had closed the app during “Save as”."
      } else {
        if (de) "Die Datei wurde nicht gespeichert, weil Android die App beendet hat. Bitte noch einmal speichern."
        else "The file was not saved because Android closed the app. Please save again."
      }
      android.util.Log.i("bergwork", "Speichern unter ohne Auftrag: $outcome")
      runOnUiThread { android.widget.Toast.makeText(app, text, android.widget.Toast.LENGTH_LONG).show() }
    }.start()
  }

  override fun onDestroy() {
    if (aktuell?.get() === this) aktuell = null
    // Die Seite dieser Activity beenden (gibt ihre Sperren frei); die neue Activity lädt sie neu
    webViews(window?.decorView).forEach { webView ->
      try {
        (webView.parent as? ViewGroup)?.removeView(webView)
        webView.destroy()
      } catch (e: Exception) {
        android.util.Log.w("bergwork", "WebView ließ sich nicht abräumen", e)
      }
    }
    super.onDestroy()
  }

  private fun webViews(view: View?): List<WebView> = when (view) {
    is WebView -> listOf(view)
    is ViewGroup -> (0 until view.childCount).flatMap { webViews(view.getChildAt(it)) }
    else -> emptyList()
  }

  // „Öffnen mit“, während die App schon läuft (launchMode singleTask): `intent` liefert den neuen Intent; die Plugins
  // (DocumentsPlugin.onNewIntent) bekommen ihn außerdem direkt.
  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    setIntent(intent)
  }

  companion object {
    @Volatile
    private var aktuell: WeakReference<MainActivity>? = null

    /** Wartet auf das Ergebnis von „Speichern unter“ (überdauert das Neuerzeugen der Activity) */
    @Volatile
    private var speichernRueckruf: ((ActivityResult) -> Unit)? = null

    /** Die lebende Activity, null zwischen Zerstören und Neuerzeugen */
    fun aktuelle(): MainActivity? = aktuell?.get()?.takeUnless { it.isFinishing || it.isDestroyed }
  }
}
