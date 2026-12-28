package app.bergwork.pdf

import java.io.File
import java.io.InputStream

/**
 * „Speichern unter“ über einen Prozessneustart hinweg. Android legt die gewählte Datei schon im Dialog an. Beendet es die
 * App, solange der Dialog offen ist, kommt das Ergebnis in einem neuen Prozess an, in dem niemand mehr auf es wartet; die
 * Datei blieb dann leer (0 Byte) und der Nutzer erfuhr nichts. Deshalb wird der Inhalt vor dem Dialog privat gesichert
 * und nach dem Neustart in die gewählte Datei geschrieben. Ohne Sicherung wird nur eine leere neue Datei wieder entfernt.
 */
internal class PendingSave(private val dir: File) {
  enum class Outcome { Saved, Removed, Failed }

  private val file get() = File(dir, "pending.pdf")

  /** Vor dem Öffnen des Dialogs: Inhalt sichern (ersetzt eine ältere Sicherung) */
  fun stash(source: () -> InputStream) {
    // Zuerst die alte Sicherung weg: scheitert das neue Sichern (Speicher voll), darf nie der Inhalt eines früheren
    // Dokuments unter dem neuen Namen landen
    clear()
    dir.mkdirs()
    val part = File(dir, "pending.tmp")
    source().use { input -> part.outputStream().use { out -> input.copyTo(out); out.fd.sync() } }
    if (!part.renameTo(file)) { part.delete(); throw java.io.IOException("Pending save not stored") }
  }

  /** Der wartende Auftrag hat das Ergebnis bekommen (gespeichert oder abgebrochen) */
  fun clear() { file.delete(); File(dir, "pending.tmp").delete() }

  /** Ergebnis ohne wartenden Auftrag (neuer Prozess). `delete` entfernt die gewählte Datei. */
  fun complete(target: DocumentTarget, recovery: File, delete: () -> Boolean): Outcome {
    val saved = file
    if (saved.exists()) {
      val result = runCatching { saveDocument(target, recovery, null, true) { saved.inputStream() } }.getOrNull()
      if (result is SaveResult.Written) { saved.delete(); return Outcome.Saved }
    }
    // Nur eine Datei, die dieser Dialog eben angelegt hat und die leer ist; eine fremde mit Inhalt bleibt unberührt
    val empty = runCatching { target.info().size == 0L || target.read()?.use { it.read() } == -1 }.getOrDefault(false)
    return if (empty && runCatching(delete).getOrDefault(false)) Outcome.Removed else Outcome.Failed
  }
}
