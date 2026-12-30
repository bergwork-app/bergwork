package app.bergwork.pdf

// „Drucken“ in der Android-App (interne Notiz pdf-android-print): Die Android-WebView tut bei window.print()
// nichts, der Knopf war tot. Die Seite gibt jetzt dasselbe fertige PDF wie beim Speichern her (Schwärzungen
// angewandt, ungespeicherte Änderungen drin), DocumentsPlugin legt es als Zwischendatei in den Cache der App und
// reicht es über PrintManager an Android: Druckdialog mit richtiger Seitenzahl und Seitenauswahl, Druck als PDF
// (scharf, keine Seitenbilder). Die Datei geht nach dem Druck oder Abbruch weg, Reste beim nächsten Start.

import android.graphics.pdf.PdfRenderer
import android.os.Bundle
import android.os.CancellationSignal
import android.os.Handler
import android.os.Looper
import android.os.ParcelFileDescriptor
import android.print.PageRange
import android.print.PrintAttributes
import android.print.PrintDocumentAdapter
import android.print.PrintDocumentInfo
import java.io.File
import java.io.FileOutputStream
import java.io.InputStream

/** Zwischendateien für den Druck in einem privaten Ordner der App; je Druck ein eigener Unterordner. */
internal class PrintFiles(private val dir: File) {
  /** Schreibt das PDF als [name] in einen neuen Unterordner und gibt die Datei zurück. */
  fun stash(name: String, source: () -> InputStream): File {
    val job = File(dir, "job-${java.util.UUID.randomUUID()}")
    if (!job.mkdirs()) throw java.io.IOException("Print folder not created")
    val file = File(job, safeName(name))
    try {
      source().use { input -> file.outputStream().use { input.copyTo(it) } }
    } catch (e: Exception) {
      job.deleteRecursively()
      throw e
    }
    return file
  }

  /** Nach dem Druck oder Abbruch: die Datei samt ihrem Unterordner. */
  fun release(file: File) {
    val job = file.parentFile ?: return
    if (job.parentFile == dir && job.name.startsWith("job-")) job.deleteRecursively() else file.delete()
  }

  /** Beim Start: Reste eines Drucks, dessen Prozess Android beendet hat. */
  fun clear() {
    dir.listFiles()?.filter { it.name.startsWith("job-") }?.forEach { it.deleteRecursively() }
  }

  companion object {
    /** Dateiname ohne Pfadzeichen, mit „.pdf“; dient auch als Name des Druckauftrags. */
    fun safeName(name: String): String {
      val clean = name.replace(Regex("[\\\\/:*?\"<>|\\u0000-\\u001f]"), "_").trim().trim('.').ifBlank { "document" }
      return if (clean.lowercase().endsWith(".pdf")) clean else "$clean.pdf"
    }
  }
}

/** Seitenzahl und Papier für den Druckdialog; unbekannt (z. B. verschlüsselt) → Android zählt selbst. */
internal class PdfFacts(val pages: Int, val media: PrintAttributes.MediaSize?)

internal fun pdfFacts(file: File): PdfFacts = try {
  ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY).use { fd ->
    PdfRenderer(fd).use { pdf ->
      val first = if (pdf.pageCount > 0) pdf.openPage(0).use { it.width to it.height } else null
      PdfFacts(pdf.pageCount, first?.let { (w, h) -> paperFor(w, h) })
    }
  }
} catch (_: Exception) {
  PdfFacts(PrintDocumentInfo.PAGE_COUNT_UNKNOWN, null)
}

/**
 * Papier wie die erste Seite (Punkte, 1/72 Zoll), damit niemand erst „Letter“ auf A4 umstellen muss; quer bei querer Seite.
 * Unbekannte Größen → Androids Vorgabe.
 */
internal fun paperFor(width: Int, height: Int): PrintAttributes.MediaSize? {
  val kurz = minOf(width, height); val lang = maxOf(width, height)
  val papier = papiere.firstOrNull { (k, l, _) -> kotlin.math.abs(kurz - k) <= 3 && kotlin.math.abs(lang - l) <= 3 }?.third ?: return null
  return if (width > height) papier.asLandscape() else papier.asPortrait()
}

private val papiere = listOf(
  Triple(595, 842, PrintAttributes.MediaSize.ISO_A4), Triple(842, 1191, PrintAttributes.MediaSize.ISO_A3),
  Triple(420, 595, PrintAttributes.MediaSize.ISO_A5), Triple(612, 792, PrintAttributes.MediaSize.NA_LETTER),
  Triple(612, 1008, PrintAttributes.MediaSize.NA_LEGAL),
)

/** Reicht ein fertiges PDF unverändert an Android; die Seitenauswahl setzt Android selbst aus allen Seiten um. */
internal class PdfPrintAdapter(
  private val file: File,
  private val name: String,
  private val pages: Int,
  private val started: () -> Unit,
  private val finished: () -> Unit,
) : PrintDocumentAdapter() {
  private val main = Handler(Looper.getMainLooper())

  override fun onStart() = started()

  override fun onLayout(old: PrintAttributes?, new: PrintAttributes, cancel: CancellationSignal?,
    callback: LayoutResultCallback, extras: Bundle?) {
    if (cancel?.isCanceled == true) return callback.onLayoutCancelled()
    val info = PrintDocumentInfo.Builder(name)
      .setContentType(PrintDocumentInfo.CONTENT_TYPE_DOCUMENT)
      .setPageCount(if (pages > 0) pages else PrintDocumentInfo.PAGE_COUNT_UNKNOWN)
      .build()
    // Das PDF hängt nicht vom Papier ab; nur beim ersten Mal ist der Inhalt „neu“.
    callback.onLayoutFinished(info, old == null)
  }

  override fun onWrite(range: Array<out PageRange>, destination: ParcelFileDescriptor, cancel: CancellationSignal?,
    callback: WriteResultCallback) {
    Thread {
      try {
        file.inputStream().use { input ->
          FileOutputStream(destination.fileDescriptor).use { out ->
            val buffer = ByteArray(64 * 1024)
            while (true) {
              if (cancel?.isCanceled == true) {
                main.post { callback.onWriteCancelled() }
                return@Thread
              }
              val n = input.read(buffer)
              if (n < 0) break
              out.write(buffer, 0, n)
            }
          }
        }
        main.post { callback.onWriteFinished(arrayOf(PageRange.ALL_PAGES)) }
      } catch (e: Exception) {
        main.post { callback.onWriteFailed(e.message ?: "write failed") }
      }
    }.start()
  }

  override fun onFinish() = finished()
}
