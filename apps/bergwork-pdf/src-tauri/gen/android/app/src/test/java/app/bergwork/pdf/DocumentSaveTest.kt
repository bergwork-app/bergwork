package app.bergwork.pdf

import java.io.ByteArrayOutputStream
import java.io.IOException
import java.io.OutputStream
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class DocumentSaveTest {
  @get:Rule val folder = TemporaryFolder()

  private class Provider : DocumentTarget {
    var bytes = byteArrayOf()
    var modified: Long? = 10
    var reportSize = true
    var readable = true
    var writes = 0
    var fail = 0
    var afterClose: (() -> Unit)? = null
    var corrupt = false
    var truncateWithoutError = false
    override fun info() = DocumentInfo(if (reportSize) bytes.size.toLong() else null, modified)
    override fun read() = if (readable) bytes.inputStream() else null
    override fun truncate(): OutputStream {
      writes++
      bytes = byteArrayOf()
      return object : ByteArrayOutputStream() {
        override fun write(b: ByteArray, off: Int, len: Int) {
          if (fail > 0) {
            fail--
            super.write(b, off, minOf(2, len))
            throw IOException("disk full")
          }
          super.write(b, off, if (truncateWithoutError) len - 1 else len)
          truncateWithoutError = false
        }
        override fun close() {
          bytes = toByteArray()
          afterClose?.invoke()
          if (corrupt) { corrupt = false; bytes[0] = 0 }
        }
      }
    }
  }

  private val provider = Provider()
  private fun save(text: String, stamp: String? = null) =
    saveDocument(provider, folder.root, stamp, stamp == null) { text.byteInputStream() }
  private fun first() = (save("original") as SaveResult.Written).stamp

  @Test fun failureHalfwayRestoresAndVerifiesOriginal() {
    val stamp = first()
    provider.fail = 1
    assertEquals(SaveResult.Restored, save("replacement", stamp))
    assertEquals("original", String(provider.bytes))
    assertEquals(3, provider.writes)
    assertTrue(folder.root.list()!!.isEmpty())
  }

  @Test fun aThirdVersionAfterCloseIsNeverOverwrittenByRollback() {
    val stamp = first()
    provider.afterClose = { provider.afterClose = null; provider.bytes = "new from other".toByteArray() }
    val result = save("my edit", stamp)
    assertEquals("new from other", String(provider.bytes))
    assertEquals(2, provider.writes)
    assertEquals("original", (result as SaveResult.Recover).file.readText())
  }

  @Test fun unreadableAfterSuccessfulCloseKeepsTheOriginalAndDoesNotReopenForWriting() {
    val stamp = first()
    provider.afterClose = { provider.readable = false }
    val result = save("my edit", stamp)
    assertEquals("my edit", String(provider.bytes))
    assertEquals(2, provider.writes)
    assertEquals("original", (result as SaveResult.Recover).file.readText())
  }

  @Test fun equalLengthCorruptionAndShortWritesBothRetainTheBackup() {
    val stamp = first()
    provider.corrupt = true
    val corrupt = save("12345678", stamp) as SaveResult.Recover
    assertEquals("original", corrupt.file.readText())
    provider.bytes = "original".toByteArray()
    provider.truncateWithoutError = true
    val shortened = save("12345678", stamp) as SaveResult.Recover
    assertEquals("original", shortened.file.readText())
    assertEquals(3, provider.writes)
  }

  @Test fun secondFailureKeepsRecoveryFile() {
    val stamp = first()
    provider.fail = 2
    val result = save("replacement", stamp) as SaveResult.Recover
    assertEquals("original", result.file.readText())
    assertEquals("pdf", result.file.extension)
  }

  @Test fun noTimestampOrSizeStillDetectsExternalWriteAndRechecksConsent() {
    provider.modified = null
    provider.reportSize = false
    val stamp = first()
    provider.bytes = "changed1".toByteArray()
    val seen = (save("mine", stamp) as SaveResult.Changed).stamp
    provider.bytes = "changed2".toByteArray()
    val again = (save("mine", seen) as SaveResult.Changed).stamp
    assertEquals(1, provider.writes)
    assertEquals("changed2", String(provider.bytes))
    assertTrue(save("mine", again) is SaveResult.Written)
    assertEquals("mine", String(provider.bytes))
  }

  @Test fun noTimestampNormalSaveReusesTargetAndChecksMultipleBlocks() {
    provider.modified = null
    val stamp = first()
    val big = "new".repeat(70_000)
    val next = save(big, stamp) as SaveResult.Written
    assertTrue(next.verified)
    assertEquals(big, String(provider.bytes))
    assertTrue(save("latest", next.stamp) is SaveResult.Written)
    assertTrue(folder.root.list()!!.isEmpty())
  }

  @Test fun neverTruncatesAnExistingUnreadableFile() {
    provider.readable = false
    provider.reportSize = false
    val written = save("only copy") as SaveResult.Written
    assertFalse(written.verified)
    assertEquals(SaveResult.NeedsCopy, save("more", written.stamp))
    assertEquals(1, provider.writes)
  }

  @Test fun missingTimestampAfterOpeningDoesNotAskAboutUnchangedContent() {
    val stamp = first()
    provider.modified = null
    assertTrue(save("new", stamp) is SaveResult.Written)
    assertEquals("new", String(provider.bytes))
  }

  @Test fun interruptedWriterLeavesSyncedBackupForNextStart() {
    val stamp = first()
    val interrupted = object : Error() {}
    try {
      saveDocument(provider, folder.root, stamp, false) {
        object : java.io.InputStream() { override fun read(): Int = throw interrupted }
      }
      fail("Expected interruption")
    } catch (error: Error) {
      assertSame(interrupted, error)
    }
    assertEquals("original", folder.root.listFiles()!!.single().readText())
  }

  @Test fun changedTimestampAloneAsksBeforeWriting() {
    val stamp = first()
    provider.modified = 11
    assertTrue(save("new", stamp) is SaveResult.Changed)
    assertEquals(1, provider.writes)
  }
}
