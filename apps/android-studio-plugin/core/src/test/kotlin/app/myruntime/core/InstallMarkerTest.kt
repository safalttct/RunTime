package app.myruntime.core

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.io.TempDir
import java.nio.file.Path

class InstallMarkerTest {
    @Test
    fun normalRestartSameFolderKeepsLogin(@TempDir dir: Path) {
        val store = InstallMarkerStore(dir)
        assertFalse(store.shouldForceResignIn(hasSession = false, "0.1.1", "/plugins/runtime-0.1.1"))
        assertFalse(store.shouldForceResignIn(hasSession = true, "0.1.1", "/plugins/runtime-0.1.1/"))
    }

    @Test
    fun inPlaceUpdateNewerVersionDifferentFolderKeepsLogin(@TempDir dir: Path) {
        val store = InstallMarkerStore(dir)
        assertFalse(store.shouldForceResignIn(hasSession = false, "0.1.1", "/plugins/runtime-0.1.1"))
        assertFalse(store.shouldForceResignIn(hasSession = true, "0.1.2", "/plugins/runtime-0.1.2"))
    }

    @Test
    fun uninstallAndReinstallSameVersionDifferentFolderForcesResignIn(@TempDir dir: Path) {
        val store = InstallMarkerStore(dir)
        assertFalse(store.shouldForceResignIn(hasSession = false, "0.1.1", "/plugins/runtime-a"))
        assertTrue(store.shouldForceResignIn(hasSession = true, "0.1.1", "/plugins/runtime-b"))
    }

    @Test
    fun uninstallClearedMarkerForcesResignInEvenIfNewerVersion(@TempDir dir: Path) {
        val store = InstallMarkerStore(dir)
        assertFalse(store.shouldForceResignIn(hasSession = false, "0.1.1", "/plugins/runtime-0.1.1"))
        store.clear()
        assertTrue(store.shouldForceResignIn(hasSession = true, "0.1.2", "/plugins/runtime-0.1.2"))
    }

    @Test
    fun missingMarkerWithExistingSessionForcesResignIn(@TempDir dir: Path) {
        val store = InstallMarkerStore(dir)
        assertTrue(store.shouldForceResignIn(hasSession = true, "0.1.1", "/plugins/runtime-0.1.1"))
        assertFalse(store.shouldForceResignIn(hasSession = true, "0.1.1", "/plugins/runtime-0.1.1"))
    }

    @Test
    fun statusBarTextMatchesVsCodeFormat() {
        assertEquals("0 mins", StatusBarText.formatDuration(0))
        assertEquals("3 hrs 8 mins", StatusBarText.formatDuration(3 * 3600 + 8 * 60))
        assertEquals("RunTime: Sign in", StatusBarText.build(false, "Tamimah.Gtcc", 0, 0, 0))
        assertEquals(
            "Tamimah.Gtcc: 40 mins today (all 2 hrs 50 mins) | Synced",
            StatusBarText.build(true, "Tamimah.Gtcc", 40 * 60, 2 * 3600 + 50 * 60, 0),
        )
        assertEquals(
            "Unassigned: 0 mins today (all 1 hr) | Pending 3",
            StatusBarText.build(true, "Unassigned", 0, 3600, 3),
        )
    }
}
