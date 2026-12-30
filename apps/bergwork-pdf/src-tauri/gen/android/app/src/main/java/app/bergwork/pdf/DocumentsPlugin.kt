package app.bergwork.pdf

// Dateien der Android-App (docs/bergwork/ANDROID.md, Seite: web/src/android-files.ts, Rust: src-tauri/src/android.rs):
// - „Öffnen mit“ / „Teilen → berg:work PDF“: ACTION_VIEW bzw. ACTION_SEND mit einer PDF. Die Bytes werden beim Start
//   und bei jedem neuen Intent gelesen und warten, bis die Seite sie mit `takeIncoming` abholt.
// - „Speichern unter“: der Android-Dialog (ACTION_CREATE_DOCUMENT); die Seite merkt sich die Adresse und schreibt beim
//   nächsten „Speichern“ mit `write` dorthin.
// - „Teilen“: das Android-Teilen-Menü (ACTION_SEND) über eine Kopie im Cache und den FileProvider der App.
// - „Drucken“: Android-Druckdialog (PrintManager) mit dem fertigen PDF als Zwischendatei im Cache (PdfPrint.kt).
// Die Bytes gehen nicht mehr als ein Base64-Text über die Brücke (bei großen PDFs zu viel für den Java-Speicher): die
// Seite schickt Blöcke an Rust (transfer.rs), Rust gibt Kotlin eine Datei im Cache (`file`); eingehende Dokumente legt
// Kotlin als Datei ab, die Seite holt sie in Blöcken.
// Activity: Tauri reicht dem Plugin die erste Activity des Prozesses. Dialoge und Teilen gehen deshalb über
// MainActivity.aktuelle(), Dateizugriffe über den App-Kontext (interne Notiz pdf-android-activity-recreated).

import android.app.Activity
import android.app.AlertDialog
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.print.PrintAttributes
import android.print.PrintManager
import android.provider.OpenableColumns
import android.provider.DocumentsContract
import android.util.Base64InputStream
import android.util.Base64
import androidx.core.content.FileProvider
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSArray
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import android.webkit.WebView
import java.io.File
import java.io.InputStream
import java.io.IOException
import java.util.Locale
import java.util.concurrent.Executors

@InvokeArg
class SaveArgs {
  var name: String = "document.pdf"
  var mime: String = "application/pdf"
  var data: String = ""
  var uri: String? = null
  var stamp: String? = null
  /** Der Inhalt als Datei im Cache (Rust legt sie an und löscht sie nach der Antwort; android.rs) */
  var file: String? = null
}

@InvokeArg
class IncomingArgs {
  var acknowledged: Array<String> = emptyArray()
  var pending: Array<String> = emptyArray()
}

@TauriPlugin
class DocumentsPlugin(private val activity: Activity) : Plugin(activity) {
  private data class Incoming(val name: String, val mime: String, val file: File?,
    val id: String = java.util.UUID.randomUUID().toString())
  private val reads = Executors.newFixedThreadPool(2)

  private val incoming = mutableListOf<Incoming>()
  /** App-Kontext: lebt so lange wie der Prozess, anders als die Activity */
  private val app get() = activity.applicationContext

  override fun load(webView: WebView) {
    super.load(webView)
    // Reste eines beendeten Prozesses (eingehende Dokumente, Übergaben von Rust) – vor dem ersten neuen Dokument
    runCatching { listOf("incoming", "transfer").forEach { File(app.cacheDir, it).deleteRecursively() } }
    receive(activity.intent)
    io.execute { offerPendingRecovery() }
    io.execute { runCatching { printFiles.clear() } }
  }

  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    receive(intent)
  }

  /** Liest die Dateien eines VIEW-/SEND-Intents; der Intent gilt danach als erledigt (kein zweites Öffnen). */
  private fun receive(intent: Intent?) {
    if (intent == null) return
    val uris = when (intent.action) {
      Intent.ACTION_VIEW -> listOfNotNull(intent.data)
      Intent.ACTION_SEND -> listOfNotNull(streamOf(intent))
      Intent.ACTION_SEND_MULTIPLE -> streamsOf(intent)
      else -> return
    }.ifEmpty {
      intent.clipData?.let { clip -> (0 until clip.itemCount).mapNotNull { clip.getItemAt(it).uri }.distinct() }.orEmpty()
    }
    val fallback = intent.type ?: "application/pdf"
    intent.action = Intent.ACTION_MAIN
    intent.data = null
    intent.removeExtra(Intent.EXTRA_STREAM)
    intent.clipData = null
    if (uris.isEmpty()) synchronized(incoming) { incoming.add(Incoming("PDF", fallback, null)) }
    for (uri in uris) reads.execute {
      // In eine Datei statt in den Speicher: die Seite holt sie in Blöcken (android_take_incoming)
      val dir = File(app.cacheDir, "incoming").apply { mkdirs() }
      val copy = File(dir, "in-${java.util.UUID.randomUUID()}")
      val file = try {
        app.contentResolver.openInputStream(uri)?.use { input -> copy.outputStream().use { input.copyTo(it) } }
          ?.let { copy }
      } catch (_: Exception) { copy.delete(); null }
      val mime = try { app.contentResolver.getType(uri) } catch (_: Exception) { null }
      synchronized(incoming) { incoming.add(Incoming(displayName(uri), mime ?: fallback, file)) }
    }
  }

  @Suppress("DEPRECATION")
  private fun streamOf(intent: Intent): Uri? = intent.getParcelableExtra(Intent.EXTRA_STREAM) as? Uri

  @Suppress("DEPRECATION")
  private fun streamsOf(intent: Intent): List<Uri> = intent.getParcelableArrayListExtra<Uri>(Intent.EXTRA_STREAM) ?: emptyList()

  private fun displayName(uri: Uri): String {
    try {
      app.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { c ->
        if (c.moveToFirst()) c.getString(0)?.let { if (it.isNotBlank()) return it }
      }
    } catch (_: Exception) {
    }
    return uri.lastPathSegment?.substringAfterLast('/')?.takeIf { it.isNotBlank() } ?: "document.pdf"
  }

  /** Keep each delivery until the editor acknowledges it. A recreated page can fetch it again. */
  @Command
  fun takeIncoming(invoke: Invoke) {
    val args = invoke.parseArgs(IncomingArgs::class.java)
    val next = synchronized(incoming) {
      incoming.filter { it.id in args.acknowledged }.forEach { it.file?.delete() }
      incoming.removeAll { it.id in args.acknowledged }
      incoming.firstOrNull { it.id !in args.pending }
    }
    val files = JSArray()
    if (next != null) {
      files.put(JSObject().apply {
        put("id", next.id)
        put("name", next.name)
        put("mime", next.mime)
        // Rust öffnet die Datei und bietet sie der Seite in Blöcken an (`transfer`)
        if (next.file != null) { put("path", next.file.absolutePath); put("size", next.file.length()) }
      })
    }
    invoke.resolve(JSObject().apply { put("files", files) })
  }

  private val io = Executors.newSingleThreadExecutor()
  private val recovery get() = File(app.noBackupFilesDir, "pdf-recovery")
  private val de get() = Locale.getDefault().language == "de"

  private fun target(uri: Uri) = uriTarget(app, uri)
  private val pending get() = PendingSave(File(app.noBackupFilesDir, "pdf-save-pending"))

  /** Der Inhalt: die Datei, die Rust abgelegt hat; ältere Seiten schickten noch Base64 (`data`). */
  private fun source(args: SaveArgs): InputStream = args.file?.let { File(it).inputStream() } ?: source(args.data)

  // Decode the bridge's Base64 string in blocks, without another document-sized array.
  private fun source(data: String) = Base64InputStream(object : InputStream() {
    var position = 0
    override fun read() = if (position == data.length) -1 else data[position++].code
    override fun read(bytes: ByteArray, offset: Int, length: Int): Int {
      if (length == 0) return 0
      if (position == data.length) return -1
      val count = minOf(length, data.length - position)
      for (i in 0 until count) bytes[offset + i] = data[position++].code.toByte()
      return count
    }
  }, Base64.DEFAULT)

  private fun choose(current: MainActivity, name: String, mime: String, chosen: (Uri?) -> Unit) {
    val intent = Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
      addCategory(Intent.CATEGORY_OPENABLE)
      type = mime
      putExtra(Intent.EXTRA_TITLE, name)
    }
    current.dokumentAnlegen(intent) { result ->
      chosen(if (result.resultCode == Activity.RESULT_OK) result.data?.data else null)
    }
  }

  @Command
  fun saveAs(invoke: Invoke) = chooseSaveAs(invoke, invoke.parseArgs(SaveArgs::class.java))

  // Den Inhalt vor dem Dialog sichern (im Hintergrund, große PDFs): beendet Android die App währenddessen, schreibt
  // MainActivity ihn nach dem Neustart in die gewählte Datei (PendingSave)
  private fun chooseSaveAs(invoke: Invoke, args: SaveArgs) = io.execute {
    runCatching { pending.stash { source(args) } }
    activity.runOnUiThread {
      val current = MainActivity.aktuelle() ?: return@runOnUiThread invoke.reject("no-activity")
      try {
        choose(current, args.name, args.mime) { uri ->
          pending.clear()
          if (uri == null) invoke.reject("cancelled")
          else if (uri.toString() == args.uri) invoke.reject("write-failed: Choose a different file")
          else writeTo(invoke, uri, args, create = true)
        }
      } catch (e: Exception) {
        invoke.reject("dialog-failed: ${e.message}")
      }
    }
  }

  @Command
  fun write(invoke: Invoke) {
    val args = invoke.parseArgs(SaveArgs::class.java)
    val uri = args.uri ?: return invoke.reject("no-uri")
    writeTo(invoke, Uri.parse(uri), args, create = false)
  }

  private fun writeTo(invoke: Invoke, uri: Uri, args: SaveArgs, create: Boolean) {
    io.execute {
      try {
        if (create) {
          try {
            app.contentResolver.takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION)
          } catch (_: SecurityException) { }
        }
        when (val result = saveDocument(target(uri), recovery, args.stamp, create) { source(args) }) {
          is SaveResult.Written -> invoke.resolve(JSObject().apply {
            put("uri", uri.toString())
            put("name", displayName(uri))
            put("stamp", result.stamp)
            put("verified", result.verified)
          })
          is SaveResult.Changed -> askOverwrite(invoke, args, uri, result.stamp)
          SaveResult.NeedsCopy -> {
            if (create) invoke.reject("write-failed: No safe copy")
            else chooseSaveAs(invoke, args)
          }
          SaveResult.Restored -> invoke.reject("write-restored")
          is SaveResult.Recover -> {
            invoke.reject("write-recovery")
            offerRecovery(result.file)
          }
        }
      } catch (e: Exception) {
        invoke.reject("write-failed: ${e.message}")
      }
    }
  }

  private fun askOverwrite(invoke: Invoke, args: SaveArgs, uri: Uri, observed: String) {
    activity.runOnUiThread {
      val current = MainActivity.aktuelle() ?: return@runOnUiThread invoke.reject("no-activity")
      AlertDialog.Builder(current)
        .setTitle(if (de) "Datei wurde außerhalb geändert" else "File changed outside the app")
        .setMessage(if (de) "„${args.name}“ überschreiben oder eine neue Datei speichern?"
          else "Overwrite “${args.name}” or save a new file?")
        .setOnCancelListener { invoke.reject("cancelled") }
        .setNegativeButton(android.R.string.cancel) { _, _ -> invoke.reject("cancelled") }
        .setNeutralButton(if (de) "Überschreiben" else "Overwrite") { _, _ ->
          // Consent is for this exact version. A further change asks again.
          args.stamp = observed
          writeTo(invoke, uri, args, create = false)
        }
        .setPositiveButton(if (de) "Speichern unter…" else "Save as…") { _, _ -> chooseSaveAs(invoke, args) }
        .show()
    }
  }

  // A private backup is inaccessible to a file manager. Offer the system picker also on the next
  // launch after cancellation, failed recovery or process death during a write.
  private fun offerPendingRecovery() {
    recovery.listFiles()?.firstOrNull { it.extension == "pdf" }?.let { offerRecovery(it) }
  }

  private fun offerRecovery(file: File) {
    activity.runOnUiThread {
      val current = MainActivity.aktuelle() ?: return@runOnUiThread
      AlertDialog.Builder(current)
        .setTitle(if (de) "Original sichern" else "Save original")
        .setMessage(if (de) "Speichern nicht bestätigt. Wähle einen Ort für die Kopie des Originals."
          else "Save not confirmed. Choose where to save a copy of the original.")
        .setNegativeButton(if (de) "Später" else "Later", null)
        .setPositiveButton(if (de) "Original sichern" else "Save original") { _, _ ->
          try {
            pending.clear()
            choose(current, file.name, "application/pdf") { uri ->
              if (uri == null) return@choose
              io.execute {
                val result = runCatching { saveDocument(target(uri), recovery, null, true) { file.inputStream() } }.getOrNull()
                if (result is SaveResult.Written && result.verified && file.delete()) offerPendingRecovery()
                else recoveryFailed()
              }
            }
          } catch (_: Exception) { recoveryFailed() }
        }
        .show()
    }
  }

  private fun recoveryFailed() = activity.runOnUiThread {
    android.widget.Toast.makeText(app, if (de) "Kopie nicht bestätigt. Das Original bleibt bis zum nächsten Start in der App."
      else "Copy not verified. The app will offer the original again on the next launch.", android.widget.Toast.LENGTH_LONG).show()
  }

  private val printFiles get() = PrintFiles(File(app.cacheDir, "print"))

  /**
   * Android-Druckdialog mit dem fertigen PDF. Antwortet, sobald der Dialog aufgeht; die Zwischendatei bleibt bis zum
   * Ende des Druckauftrags (Drucken oder Abbrechen) und wird dann gelöscht.
   */
  @Command
  fun print(invoke: Invoke) {
    val args = invoke.parseArgs(SaveArgs::class.java)
    io.execute {
      val files = printFiles
      val file = try { files.stash(args.name) { source(args) } } catch (e: Exception) {
        return@execute invoke.reject("print-failed: ${e.message}")
      }
      val facts = pdfFacts(file)
      activity.runOnUiThread {
        val current = MainActivity.aktuelle()
        val manager = current?.getSystemService(Context.PRINT_SERVICE) as? PrintManager
        if (current == null || manager == null) {
          files.release(file)
          return@runOnUiThread invoke.reject(if (current == null) "no-activity" else "no-print-service")
        }
        // Wach bleiben, bis Android den Auftrag abgeschlossen hat (DruckWache.kt)
        val wache = DruckWache.an(app)
        try {
          // Papier wie die erste Seite (A4 bei A4, quer bei querer Seite), sonst Androids Vorgabe
          val attributes = PrintAttributes.Builder().apply { facts.media?.let { setMediaSize(it) } }.build()
          val job = manager.print(file.name, PdfPrintAdapter(file, file.name, facts.pages, wache::start) {
            files.release(file)
            wache.fertig()
          }, attributes)
          if (job == null) throw IllegalStateException("Print dialog unavailable")
          invoke.resolve(JSObject())
        } catch (e: Exception) {
          files.release(file)
          wache.fertig()
          invoke.reject("print-failed: ${e.message}")
        }
      }
    }
  }

  /** Android-Teilen-Menü mit einer Kopie im Cache */
  @Command
  fun share(invoke: Invoke) {
    val args = invoke.parseArgs(SaveArgs::class.java)
    io.execute {
      try {
        val dir = File(app.cacheDir, "share").apply { mkdirs() }
        // Each chooser owns its copy. A second request must not replace the first one's bytes.
        val cutoff = System.currentTimeMillis() - 24 * 60 * 60 * 1000
        dir.listFiles()?.filter { it.name.startsWith("out-") && it.lastModified() < cutoff }
          ?.forEach { it.deleteRecursively() }
        val destination = File(dir, "out-${java.util.UUID.randomUUID()}").apply { mkdir() }
        val safe = args.name.replace(Regex("[\\\\/:*?\"<>|]"), "_").ifBlank { "document.pdf" }
        val file = File(destination, safe)
        source(args).use { input -> file.outputStream().use { input.copyTo(it) } }
        val uri = FileProvider.getUriForFile(app, "${app.packageName}.fileprovider", file)
        val send = Intent(Intent.ACTION_SEND).apply {
          type = args.mime
          putExtra(Intent.EXTRA_STREAM, uri)
          addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
        activity.runOnUiThread {
          val current = MainActivity.aktuelle() ?: return@runOnUiThread invoke.reject("no-activity")
          try {
            current.startActivity(Intent.createChooser(send, null))
            invoke.resolve(JSObject())
          } catch (e: Exception) {
            invoke.reject("share-failed: ${e.message}")
          }
        }
      } catch (e: Exception) {
        invoke.reject("share-failed: ${e.message}")
      }
    }
  }
}

/** Eine Datei hinter einer content://-Adresse; auch für MainActivity (Ergebnis nach einem Prozessneustart) */
internal fun uriTarget(context: Context, uri: Uri) = object : DocumentTarget {
  private val resolver = context.applicationContext.contentResolver
  override fun info(): DocumentInfo {
    val size = OpenableColumns.SIZE
    val modified = DocumentsContract.Document.COLUMN_LAST_MODIFIED
    return try {
      resolver.query(uri, arrayOf(size, modified), null, null, null)?.use { cursor ->
        if (!cursor.moveToFirst()) return@use null
        fun column(name: String): Long? {
          val i = cursor.getColumnIndex(name)
          return if (i < 0 || cursor.isNull(i)) null else cursor.getLong(i)
        }
        DocumentInfo(column(size)?.takeIf { it >= 0 }, column(modified)?.takeIf { it > 0 })
      } ?: DocumentInfo()
    } catch (_: Exception) { DocumentInfo() }
  }
  override fun read() = resolver.openInputStream(uri)
  override fun truncate() = resolver.openOutputStream(uri, "wt") ?: throw IOException("No output stream")
}
