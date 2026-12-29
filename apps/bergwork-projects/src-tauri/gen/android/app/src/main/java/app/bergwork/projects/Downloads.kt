package app.bergwork.projects

import android.Manifest
import android.content.ClipData
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.media.MediaScannerConnection
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.os.Handler
import android.os.Looper
import android.provider.MediaStore
import android.provider.OpenableColumns
import android.webkit.MimeTypeMap
import androidx.annotation.RequiresApi
import androidx.core.content.FileProvider
import app.tauri.annotation.InvokeArg
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import java.io.File
import java.io.FileNotFoundException
import java.io.InputStream
import java.util.UUID
import java.util.concurrent.Executors

@InvokeArg
class DownloadArgs {
  var path = ""
  var name = ""
  var share = false
}

// Nur der private Übergabeordner der App ist eine Quelle. Zurück geht eine Kennung mit dem tatsächlichen
// Dateinamen. Die Seite kann damit ausschließlich eigene fertige Downloads öffnen, nie beliebige content-URIs.
object Downloads {
  private val io = Executors.newSingleThreadExecutor()
  private val main = Handler(Looper.getMainLooper())
  private val waiting = mutableListOf<(Boolean) -> Unit>()
  private data class Saved(val uri: Uri, val name: String, val type: String)
  private val saved = LinkedHashMap<String, Saved>()

  fun permissionResult(granted: Boolean) {
    val callbacks = waiting.toList()
    waiting.clear()
    callbacks.forEach { it(granted) }
  }

  private fun permitted(app: Context, run: (Boolean) -> Unit) {
    main.post {
      val permission = Manifest.permission.WRITE_EXTERNAL_STORAGE
      if (Build.VERSION.SDK_INT >= 29 || app.checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED) {
        run(true)
      } else {
        waiting.add(run)
        if (waiting.size == 1) {
          try {
            MainActivity.aktuelle()?.downloadPermission?.launch(permission) ?: permissionResult(false)
          } catch (_: Exception) {
            permissionResult(false)
          }
        }
      }
    }
  }

  fun save(app: Context, invoke: Invoke) {
    val args = invoke.parseArgs(DownloadArgs::class.java)
    permitted(app) { allowed ->
      if (!allowed) invoke.reject("permission")
      else io.execute {
        try {
          // Wurde die frühere Anfrage abgelehnt, kann die Übernahme mit dem jetzt gewährten Recht weitergehen.
          if (Build.VERSION.SDK_INT < 29) migrate(app)
          val file = File(args.path).canonicalFile
          require(file.parentFile == File(app.cacheDir, "uebergabe").canonicalFile && file.isFile)
          require(args.name.isNotBlank() && File(args.name).name == args.name && args.name !in listOf(".", ".."))
          val result = publish(app, file, args.name)
          val key = "bw-download:${UUID.randomUUID()}/${result.name}"
          synchronized(saved) {
            saved[key] = result
            // Die Übertragungsliste hält 30 Einträge.
            if (saved.size > 128) saved.remove(saved.keys.first())
          }
          invoke.resolve(JSObject().apply { put("path", key) })
        } catch (_: Exception) {
          invoke.reject("download")
        }
      }
    }
  }

  fun open(invoke: Invoke) {
    val args = invoke.parseArgs(DownloadArgs::class.java)
    main.post {
      try {
        val file = checkNotNull(synchronized(saved) { saved[args.path] })
        val uri = if (args.share) named(file) else file.uri
        val intent = if (args.share) {
          Intent(Intent.ACTION_SEND).setType(file.type).putExtra(Intent.EXTRA_STREAM, uri).putExtra(Intent.EXTRA_TITLE, file.name)
        } else Intent(Intent.ACTION_VIEW).setDataAndType(uri, file.type)
        intent.clipData = ClipData.newRawUri(file.name, uri)
        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        // außenwirkung: Der Nutzer wählt die empfangende App. Nur diese Datei, nur Lesen.
        checkNotNull(MainActivity.aktuelle()).startActivity(if (args.share) Intent.createChooser(intent, null) else intent)
        invoke.resolve(JSObject())
      } catch (_: Exception) {
        invoke.reject("open")
      }
    }
  }

  // MediaStore-Adressen enden mit einer Nummer, der Teilen-Dialog zeigt dann sie statt des Dateinamens. Die eigene Datei
  // liest die App auch über ihren Pfad; geht das nicht, bleibt es bei der Nummer.
  @Suppress("DEPRECATION")
  private fun named(file: Saved): Uri {
    val app = checkNotNull(MainActivity.aktuelle())
    val own = File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS), file.name)
    return runCatching {
      check(own.canRead())
      FileProvider.getUriForFile(app, "${app.packageName}.fileprovider", own)
    }.getOrDefault(file.uri)
  }

  // Einmal im Hintergrund. Nach einem Abbruch die bereits geprüfte Kopie wiederfinden, auch wenn das Löschen
  // des Originals nicht mehr gelang. Ohne Recht bleiben die Quellen bis zum nächsten erlaubten Versuch liegen.
  @Volatile private var started = false
  @Synchronized fun migrate(app: Context) {
    if (started) return
    started = true
    io.execute {
      try {
        val prefs = app.getSharedPreferences("download-migration", Context.MODE_PRIVATE)
        if (prefs.getBoolean("done", false)) return@execute
        val dir = app.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS)?.canonicalFile ?: return@execute
        val old = dir.listFiles()?.filter { it.isFile && !it.name.endsWith(".bergwork-part") && it.canonicalFile.parentFile == dir } ?: return@execute
        if (old.isEmpty()) {
          prefs.edit().putBoolean("done", true).apply()
          return@execute
        }
        if (Build.VERSION.SDK_INT < 29 && app.checkSelfPermission(Manifest.permission.WRITE_EXTERNAL_STORAGE) != PackageManager.PERMISSION_GRANTED) {
          // Eine Ablehnung respektieren. Bei späteren Starts nicht erneut fragen.
          if (prefs.getBoolean("asked", false)) {
            started = false
            return@execute
          }
          prefs.edit().putBoolean("asked", true).apply()
        }
        permitted(app) { allowed ->
          if (!allowed) started = false
          else io.execute {
            for (file in old) {
              try {
                val key = "copy:${file.name}"
                val previous = prefs.getString(key, null)?.let(Uri::parse)
                // Schon veröffentlicht oder noch IS_PENDING? Erst vergleichen, niemals blind erneut kopieren.
                if (previous != null && verified(app, file, previous)) {
                  if (Build.VERSION.SDK_INT >= 29 && previous.authority == MediaStore.AUTHORITY) finishPending(app, previous)
                } else {
                  val result = publish(app, file, file.name) { uri ->
                    check(prefs.edit().putString(key, uri.toString()).commit())
                  }
                  check(verified(app, file, result.uri))
                }
                // außenwirkung: Erst nach Größen- und Bytevergleich der öffentlichen Kopie das Original entfernen.
                check(file.delete())
              } catch (_: Exception) {
                android.util.Log.w("bergwork", "Download migration incomplete")
              }
            }
            if (old.none { it.exists() }) prefs.edit().clear().putBoolean("done", true).apply()
          }
        }
      } catch (_: Exception) {
        android.util.Log.w("bergwork", "Download directory unavailable")
      }
    }
  }

  private fun verified(app: Context, file: File, uri: Uri): Boolean {
    val input = try {
      checkNotNull(app.contentResolver.openInputStream(uri))
    } catch (_: FileNotFoundException) {
      return false
    }
    input.use { verify(file, it) }
    return true
  }

  @RequiresApi(29)
  private fun finishPending(app: Context, uri: Uri) {
    val resolver = app.contentResolver
    val pending = MediaStore.MediaColumns.IS_PENDING
    checkNotNull(resolver.query(uri, arrayOf(pending), null, null, null)).use {
      check(it.moveToFirst())
      if (it.getInt(0) == 0) return
    }
    check(resolver.update(uri, ContentValues().apply { put(pending, 0) }, null, null) == 1)
  }

  private fun verify(file: File, input: InputStream) {
    val buffer = ByteArray(64 * 1024)
    val other = ByteArray(buffer.size)
    var size = 0L
    file.inputStream().use { source ->
      while (true) {
        val n = source.read(buffer)
        if (n < 0) break
        var offset = 0
        while (offset < n) {
          val read = input.read(other, offset, n - offset)
          check(read > 0)
          offset += read
        }
        for (i in 0 until n) check(buffer[i] == other[i])
        size += n
      }
    }
    check(input.read() == -1 && size == file.length())
  }

  private fun numbered(name: String, n: Int): String {
    if (n == 1) return name
    val dot = name.lastIndexOf('.').takeIf { it > 0 } ?: name.length
    return "${name.take(dot)} ($n)${name.drop(dot)}"
  }

  private fun publish(app: Context, file: File, name: String, beforePublish: ((Uri) -> Unit)? = null): Saved {
    val type = MimeTypeMap.getSingleton().getMimeTypeFromExtension(File(name).extension.lowercase()) ?: "application/octet-stream"
    // außenwirkung: Öffentliche Downloads, unter einem neuen Namen und erst nach vollständiger Übertragung.
    return if (Build.VERSION.SDK_INT >= 29) media(app, file, name, type, beforePublish) else legacy(app, file, name, type, beforePublish)
  }

  @RequiresApi(29)
  private fun media(app: Context, file: File, name: String, type: String, beforePublish: ((Uri) -> Unit)?): Saved {
    val resolver = app.contentResolver
    val collection = MediaStore.Downloads.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY)
    val relative = Environment.DIRECTORY_DOWNLOADS + "/"
    val names = mutableSetOf<String>()
    resolver.query(collection, arrayOf(OpenableColumns.DISPLAY_NAME), "relative_path = ?", arrayOf(relative), null)?.use {
      while (it.moveToNext()) names.add(it.getString(0))
    }
    // Fremde Downloads sind nicht immer in der Abfrage sichtbar. MediaStore löst die Kollision dann selbst.
    val next = (1..10000).asSequence().map { numbered(name, it) }.first { it !in names }
    val values = ContentValues().apply {
      put(MediaStore.MediaColumns.DISPLAY_NAME, next)
      put(MediaStore.MediaColumns.MIME_TYPE, type)
      put(MediaStore.MediaColumns.RELATIVE_PATH, relative)
      put(MediaStore.MediaColumns.IS_PENDING, 1)
    }
    val uri = checkNotNull(resolver.insert(collection, values))
    try {
      checkNotNull(resolver.openOutputStream(uri)).use { out ->
        file.inputStream().use { check(it.copyTo(out) == file.length()) }
      }
      if (beforePublish != null) {
        check(verified(app, file, uri))
        beforePublish(uri)
      }
      // außenwirkung: Erst jetzt darf der Eintrag für andere Apps sichtbar werden.
      finishPending(app, uri)
      // Erst beim Veröffentlichen kann Android noch einen freien Namen wählen.
      val actual = runCatching {
        resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use {
          if (it.moveToFirst()) it.getString(0) else null
        }
      }.getOrNull() ?: next
      return Saved(uri, actual, type)
    } catch (e: Exception) {
      resolver.delete(uri, null, null)
      throw e
    }
  }

  @Suppress("DEPRECATION")
  private fun legacy(app: Context, file: File, name: String, type: String, beforePublish: ((Uri) -> Unit)?): Saved {
    val dir = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS)
    check(dir.isDirectory || dir.mkdirs())
    val part = File.createTempFile(".bergwork-", ".part", dir)
    try {
      part.outputStream().use { out ->
        file.inputStream().use { check(it.copyTo(out) == file.length()) }
        out.fd.sync()
      }
      if (beforePublish != null) part.inputStream().use { verify(file, it) }
      val dest = (1..10000).asSequence().map { File(dir, numbered(name, it)) }.first { it.createNewFile() }
      val uri = try {
        val target = FileProvider.getUriForFile(app, "${app.packageName}.fileprovider", dest)
        beforePublish?.invoke(target)
        // außenwirkung: Nur die fertige Datei unter dem gerade reservierten Namen ablegen.
        check(part.renameTo(dest))
        target
      } catch (e: Exception) {
        dest.delete()
        throw e
      }
      MediaScannerConnection.scanFile(app, arrayOf(dest.path), arrayOf(type), null)
      return Saved(uri, dest.name, type)
    } finally {
      part.delete()
    }
  }
}
