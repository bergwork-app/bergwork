package app.bergwork.pdf

import java.io.File
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.security.MessageDigest

/** The provider can omit either column. A readable stream is stronger evidence than stale cloud metadata. */
internal data class DocumentInfo(val size: Long? = null, val modified: Long? = null)
internal interface DocumentTarget {
  fun info(): DocumentInfo
  fun read(): InputStream?
  fun truncate(): OutputStream
}

internal sealed class SaveResult {
  data class Written(val stamp: String, val verified: Boolean) : SaveResult()
  data class Changed(val stamp: String) : SaveResult()
  object NeedsCopy : SaveResult()
  object Restored : SaveResult()
  data class Recover(val file: File) : SaveResult()
}

private data class Content(val size: Long, val sha: String) {
  fun stamp(info: DocumentInfo) = "$size:${info.modified ?: 0}:$sha"

  fun matches(expected: String?, info: DocumentInfo): Boolean {
    val fields = expected?.split(':') ?: return false
    if (fields.size != 3 || fields[0].toLongOrNull() != size || fields[2] != sha) return false
    val modified = fields[1].toLongOrNull() ?: return false
    return modified == 0L || info.modified == null || modified == info.modified
  }
}

// One bounded buffer for backup, writing, verification and rollback, independent of the file size.
private fun copy(input: InputStream, output: OutputStream? = null): Content {
  val buffer = ByteArray(64 * 1024)
  val digest = MessageDigest.getInstance("SHA-256")
  var size = 0L
  while (true) {
    val n = input.read(buffer)
    if (n < 0) break
    output?.write(buffer, 0, n)
    digest.update(buffer, 0, n)
    size += n
  }
  return Content(size, digest.digest().joinToString("") { "%02x".format(it) })
}

private fun DocumentTarget.contents() = read()?.use { copy(it) }

/** A new ACTION_CREATE_DOCUMENT may be write-only. Existing files always require a readable backup. */
internal fun saveDocument(
  target: DocumentTarget, recovery: File, expected: String?, create: Boolean, source: () -> InputStream
): SaveResult {
  val before = target.info()
  var backup: File? = null
  var original: Content? = null
  // Even an unexpected process/runtime failure after truncation must leave the backup available.
  var verified = false
  try {
    if (!create || (before.size ?: 0) > 0) {
      // The private .tmp is never offered as a recovery file. Publish it only after a complete, synced copy.
      recovery.mkdirs()
      val part = File.createTempFile("original-", ".tmp", recovery)
      try {
        // Held in a val: the Android build's Kotlin does not follow a var set inside a try.
        val content = try {
          val input = target.read() ?: return SaveResult.NeedsCopy
          input.use {
            part.outputStream().use { out -> copy(it, out).also { out.fd.sync() } }
          }
        } catch (_: Exception) {
          return SaveResult.NeedsCopy
        }
        original = content
        val after = target.info()
        val observed = content.stamp(after)
        if ((before.size != null && before.size != content.size) || before != after) return SaveResult.NeedsCopy
        if (!create && !content.matches(expected, after)) return SaveResult.Changed(observed)
        val ready = File(recovery, part.nameWithoutExtension + ".pdf")
        if (!part.renameTo(ready)) throw IOException("Backup failed")
        backup = ready
      } finally {
        part.delete()
      }
    }
    var opened = false
    var closed = false
    try {
      val written = source().use { input ->
        target.truncate().also { opened = true }.use { out -> copy(input, out) }.also { closed = true }
      }
      val actual = try { target.contents() } catch (e: Exception) {
        if (backup != null) throw e
        null
      }
      val after = target.info()
      if (actual != null && actual != written) throw IOException("Read-back mismatch")
      if (actual == null && (backup != null || (after.size != null && after.size != written.size))) {
        throw IOException("Cannot verify saved document")
      }
      verified = actual != null
      return SaveResult.Written(written.stamp(after), verified)
    } catch (failure: Exception) {
      val saved = backup ?: throw failure
      // Once close succeeded a different version can belong to another writer or a cloud sync.
      // Only a failed write to a stream we actually opened permits automatic rollback.
      if (closed || !opened) return SaveResult.Recover(saved)
      verified = try { target.contents() == original } catch (_: Exception) { false }
      if (verified) return SaveResult.Restored
      verified = try {
        saved.inputStream().use { input -> target.truncate().use { out -> copy(input, out) } }
        target.contents() == original
      } catch (_: Exception) { false }
      return if (verified) SaveResult.Restored else SaveResult.Recover(saved)
    }
  } finally {
    if (verified) backup?.delete()
  }
}
