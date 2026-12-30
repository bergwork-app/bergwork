package app.bergwork.pdf

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

// DruckWache (FINISH 28.12.): nie stopService vor startForeground – sonst beendet Android die App.
class AuftraegeTest {
  @Test
  fun aJobEndedBeforeTheServiceIsInFrontLetsItLeaveRightAfterStartForeground() {
    val jobs = Auftraege()
    jobs.an()
    assertFalse("noch nicht im Vordergrund: nicht von außen beenden", jobs.aus())
    assertTrue("nach startForeground geht die Wache selbst", jobs.imVordergrund())
  }

  @Test
  fun theServiceStaysWhileAnotherJobIsOpen() {
    val jobs = Auftraege()
    jobs.an(); jobs.an()
    assertFalse(jobs.imVordergrund())
    assertFalse(jobs.aus())
    assertTrue(jobs.aus())
  }

  @Test
  fun manyQuickCancelsNeverGoBelowZero() {
    val jobs = Auftraege()
    repeat(5) { jobs.an(); jobs.aus() }
    jobs.aus()
    assertEquals(0, jobs.offen)
    assertTrue(jobs.imVordergrund())
    jobs.weg()
    jobs.an()
    assertFalse("ein neuer Auftrag nach dem Ende: die neue Wache ist noch nicht vorn", jobs.aus())
  }

  @Test
  fun backBeforeThePrintDialogReleasesOnlyThisJobEvenWithALateFinish() {
    val jobs = Auftraege()
    jobs.an()
    jobs.an()
    val abandoned = DruckBegleitung { jobs.aus() }
    abandoned.startfristAbgelaufen()
    assertEquals(1, jobs.offen)
    abandoned.fertig()
    assertEquals(1, jobs.offen)
  }

  @Test
  fun anOpenDialogCanWaitForTheUserPastTheStartDeadline() {
    var count = 0
    val job = DruckBegleitung { count++ }
    job.start()
    job.startfristAbgelaufen()
    assertEquals(0, count)
    job.fertig()
    assertEquals(1, count)
  }
}
