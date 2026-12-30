package app.bergwork.pdf

// Hält die App wach, solange Android einen Druckauftrag von ihr bearbeitet (pdf-android-print.md).
// Während der Druckdialog vorne ist, gilt die App als „im Hintergrund“; Android friert sie nach rund 10 s ein und
// beendet sie, sobald der Druckdienst die Seiten abholen will – der Druck „Als PDF speichern“ ergab 0 Byte
// (Emulator Android 15, 28.12.). Ein kurzer Vordergrunddienst ab „Drucken“ bis zum Ende des Auftrags verhindert das.
//
// Beenden nie von außen (stopService): endet ein Auftrag, bevor der Dienst startForeground erreicht hat (sofort
// abgebrochen, print wirft), beendet Android sonst die ganze App („did not then call startForeground“). Der Dienst geht
// erst in den Vordergrund und prüft dann selbst, ob noch ein Auftrag offen ist (Auftraege).

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import java.util.Locale

/** Offene Druckaufträge; entscheidet, wann die Wache gehen darf. Nur auf dem Haupt-Thread benutzt. */
internal class Auftraege {
  var offen = 0
    private set
  /** Wache ist im Vordergrund (startForeground ist durch) */
  var wach = false
    private set

  fun an() { offen += 1 }

  /** Ein Auftrag ist zu Ende. `true`: die Wache soll jetzt gehen (sie ist schon im Vordergrund). */
  fun aus(): Boolean {
    offen = maxOf(0, offen - 1)
    return offen == 0 && wach
  }

  /** startForeground ist durch. `true`: inzwischen ist kein Auftrag mehr offen, die Wache geht gleich wieder. */
  fun imVordergrund(): Boolean {
    wach = true
    return offen == 0
  }

  fun weg() { wach = false }
}

// Zurück vor dem Druckdialog: Android ruft dann unter Umständen weder onStart noch onFinish auf.
// Ein verspätetes onFinish darf die Wache eines anderen Auftrags nicht beenden.
internal class DruckBegleitung(private val beenden: () -> Unit) {
  private var gestartet = false
  private var beendet = false

  fun start() { gestartet = true }
  fun startfristAbgelaufen() { if (!gestartet) fertig() }
  fun fertig() {
    if (beendet) return
    beendet = true
    beenden()
  }
}

class DruckWache : Service() {
  private val spaetestens = Runnable { gehen() }

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    val de = Locale.getDefault().language == "de"
    val manager = getSystemService(NotificationManager::class.java)
    if (Build.VERSION.SDK_INT >= 26) {
      manager?.createNotificationChannel(NotificationChannel(KANAL, if (de) "Drucken" else "Printing",
        NotificationManager.IMPORTANCE_LOW))
    }
    val hinweis = NotificationCompat.Builder(this, KANAL)
      .setSmallIcon(R.drawable.ic_druck)
      .setContentTitle(if (de) "Druck läuft" else "Printing")
      .setContentText(if (de) "berg:work PDF gibt das Dokument an Android weiter." else "berg:work PDF is handing the document to Android.")
      .setOngoing(true)
      .setSilent(true)
      .build()
    val art = if (Build.VERSION.SDK_INT >= 34) ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE else 0
    try {
      ServiceCompat.startForeground(this, NUMMER, hinweis, art)
    } catch (_: Exception) {
      stopSelf()
      return START_NOT_STICKY
    }
    instanz = this
    // Ein Auftrag, der nie zu Ende gemeldet wird, hält die App nicht ewig wach.
    haupt.removeCallbacks(spaetestens)
    haupt.postDelayed(spaetestens, 30 * 60 * 1000L)
    if (auftraege.imVordergrund()) gehen()
    return START_NOT_STICKY
  }

  private fun gehen() {
    haupt.removeCallbacks(spaetestens)
    ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
    stopSelf()
  }

  /** App aus der Liste der letzten Apps geschoben: kein Hinweis „Druck läuft“ ohne App. */
  override fun onTaskRemoved(rootIntent: Intent?) {
    gehen()
    super.onTaskRemoved(rootIntent)
  }

  override fun onDestroy() {
    haupt.removeCallbacks(spaetestens)
    if (instanz === this) instanz = null
    auftraege.weg()
    super.onDestroy()
  }

  companion object {
    private const val KANAL = "druck"
    private const val NUMMER = 7301
    private val haupt = Handler(Looper.getMainLooper())
    private val auftraege = Auftraege()
    private var instanz: DruckWache? = null

    /**
     * Ab „Drucken“, VOR dem Druckdialog: nur solange die App vorne ist, erlaubt Android den Start (danach
     * „Background started FGS: Disallowed“, Emulator 28.12.). Ein verweigerter Start zählt nicht als offener Auftrag.
     */
    internal fun an(context: Context): DruckBegleitung {
      auftraege.an()
      try {
        ContextCompat.startForegroundService(context, Intent(context, DruckWache::class.java))
      } catch (_: Exception) {
        // Ohne Wache druckt es trotzdem, solange der Dialog schnell genug ist.
        if (auftraege.aus()) instanz?.gehen()
        return DruckBegleitung {}
      }
      val auftrag = DruckBegleitung { if (auftraege.aus()) instanz?.gehen() }
      haupt.postDelayed({ auftrag.startfristAbgelaufen() }, 15_000L)
      return auftrag
    }
  }
}
