package app.bergwork.pdf

import java.io.ByteArrayOutputStream
import java.io.OutputStream
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

// „Speichern unter“, wenn Android die App während des Dialogs beendet (Handprüfung 28.12.: die gewählte Datei blieb
// mit 0 Byte liegen, die App sagte nichts).
class PendingSaveTest {
  @get:Rule val folder = TemporaryFolder()

  /** Die Datei, die ACTION_CREATE_DOCUMENT eben angelegt hat: leer */
  private class Created(var bytes: ByteArray = byteArrayOf()) : DocumentTarget {
    var deleted = false
    override fun info() = DocumentInfo(bytes.size.toLong(), 10)
    override fun read() = bytes.inputStream()
    override fun truncate(): OutputStream = object : ByteArrayOutputStream() {
      override fun close() { bytes = toByteArray() }
    }
  }

  private val pending get() = PendingSave(folder.root.resolve("pending"))
  private val recovery get() = folder.root.resolve("recovery")

  @Test fun afterRestartTheStashedDocumentIsWrittenIntoTheChosenFile() {
    pending.stash { "%PDF-1.7 gedrehte Seite".byteInputStream() }
    val target = Created()
    val outcome = pending.complete(target, recovery) { target.deleted = true; true }
    assertEquals(PendingSave.Outcome.Saved, outcome)
    assertEquals("%PDF-1.7 gedrehte Seite", String(target.bytes))
    assertFalse(target.deleted)
    assertFalse(folder.root.resolve("pending/pending.pdf").exists())
  }

  @Test fun withoutStashTheEmptyNewFileIsRemovedNotLeftBehind() {
    val target = Created()
    assertEquals(PendingSave.Outcome.Removed, pending.complete(target, recovery) { target.deleted = true; true })
    assertTrue(target.deleted)
  }

  @Test fun aFileWithContentIsNeverDeleted() {
    val target = Created("fremder Inhalt".toByteArray())
    assertEquals(PendingSave.Outcome.Failed, pending.complete(target, recovery) { target.deleted = true; true })
    assertFalse(target.deleted)
    assertEquals("fremder Inhalt", String(target.bytes))
  }

  @Test fun aFailedStashNeverLeavesTheOldDocumentBehind() {
    pending.stash { "altes Dokument".byteInputStream() }   // voriger Dialog, nie ein Ergebnis
    folder.root.resolve("pending/pending.tmp").writeText("halb")
    assertThrows(java.io.IOException::class.java) {
      pending.stash { object : java.io.InputStream() { override fun read(): Int = throw java.io.IOException("Speicher voll") } }
    }
    assertFalse(folder.root.resolve("pending/pending.pdf").exists())
    val target = Created()
    assertEquals(PendingSave.Outcome.Removed, pending.complete(target, recovery) { target.deleted = true; true })
    assertTrue(target.deleted)
    assertEquals(0, target.bytes.size)
  }

  @Test fun theWaitingRequestClearsTheStash() {
    pending.stash { "a".byteInputStream() }
    pending.clear()
    val target = Created()
    assertEquals(PendingSave.Outcome.Removed, pending.complete(target, recovery) { target.deleted = true; true })
  }
}
