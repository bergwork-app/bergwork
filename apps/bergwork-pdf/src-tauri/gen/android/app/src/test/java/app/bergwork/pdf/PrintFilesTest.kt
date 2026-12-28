package app.bergwork.pdf

import java.io.ByteArrayInputStream
import java.io.File
import java.io.IOException
import java.io.InputStream
import java.nio.file.Files
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

// „Drucken“ auf Android (PdfPrint.kt): die Zwischendatei liegt nur im privaten Ordner und geht nach dem Druck weg.
class PrintFilesTest {
  private fun folder(): File = Files.createTempDirectory("print").toFile()

  @Test
  fun theStashedFileHoldsTheExactBytesUnderTheDocumentName() {
    val dir = folder()
    val bytes = "%PDF-1.7 geschwärzt".toByteArray()
    val file = PrintFiles(dir).stash("Bericht März.pdf") { ByteArrayInputStream(bytes) }
    assertEquals("Bericht März.pdf", file.name)
    assertEquals(dir, file.parentFile.parentFile)
    assertArrayEquals(bytes, file.readBytes())
  }

  @Test
  fun releaseRemovesTheFileAndItsJobFolderButNotOtherJobs() {
    val dir = folder()
    val files = PrintFiles(dir)
    val first = files.stash("a.pdf") { ByteArrayInputStream(byteArrayOf(1)) }
    val second = files.stash("a.pdf") { ByteArrayInputStream(byteArrayOf(2)) }
    files.release(first)
    assertFalse(first.parentFile.exists())
    assertTrue(second.exists())
    assertArrayEquals(byteArrayOf(2), second.readBytes())
  }

  @Test
  fun aFailedWriteLeavesNothingBehind() {
    val dir = folder()
    val broken = object : InputStream() { override fun read(): Int = throw IOException("kaputt") }
    try {
      PrintFiles(dir).stash("x.pdf") { broken }
      fail("expected IOException")
    } catch (_: IOException) {
    }
    assertEquals(0, dir.listFiles()?.size ?: 0)
  }

  @Test
  fun clearRemovesLeftoversOfAKilledProcessOnly() {
    val dir = folder()
    val left = PrintFiles(dir).stash("alt.pdf") { ByteArrayInputStream(byteArrayOf(1)) }
    val other = File(dir, "nicht-von-uns").apply { writeText("x") }
    PrintFiles(dir).clear()
    assertFalse(left.exists())
    assertTrue(other.exists())
  }

  @Test
  fun namesLoseFolderCharactersAndAlwaysEndInPdf() {
    assertEquals("a_b.pdf", PrintFiles.safeName("a/b"))
    assertEquals("Plan.PDF", PrintFiles.safeName("Plan.PDF"))
    assertEquals("document.pdf", PrintFiles.safeName("  "))
    assertEquals("x_y.pdf", PrintFiles.safeName("x:y.pdf"))
  }
}
