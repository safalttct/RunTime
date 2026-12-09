package app.myruntime.core

import com.google.gson.Gson
import java.nio.file.Files
import java.nio.file.Path
import java.nio.file.StandardCopyOption
import java.time.Instant
import java.util.UUID

data class InstallMarker(
    val version: String = "",
    val installDir: String = "",
    val installedAt: String = "",
)

/**
 * Mirrors the VS Code / Cursor & Visual Studio install-marker check:
 * - Uninstall + reinstall (marker missing, or install folder changed with version <= previous) => force Sign In.
 * - In-place plugin update (marker present, install folder changed with version > previous) => preserve Sign In.
 * - Normal restart (same install folder) => preserve Sign In.
 */
class InstallMarkerStore(private val storageDir: Path) {
    private val gson = Gson()
    private val markerPath: Path = storageDir.resolve("install-marker.json")

    init {
        Files.createDirectories(storageDir)
    }

    fun shouldForceResignIn(hasSession: Boolean, currentVersion: String, currentInstallDir: String): Boolean {
        val normalizedDir = normalizeDir(currentInstallDir)
        val normalizedVersion = currentVersion.trim()

        if (!hasSession) {
            write(normalizedVersion, normalizedDir)
            return false
        }

        val previous = read()
        write(normalizedVersion, normalizedDir)

        if (previous == null) {
            // Marker was cleared on uninstall (or missing from a pre-marker install).
            return true
        }

        if (normalizeDir(previous.installDir).equals(normalizedDir, ignoreCase = true)) {
            // Same plugin install folder: normal Android Studio restart.
            return false
        }

        // Different plugin folder: keep login ONLY on a strict forward version upgrade (in-place update).
        return !isNewerVersion(normalizedVersion, previous.version)
    }

    fun clear() {
        runCatching { Files.deleteIfExists(markerPath) }
    }

    private fun read(): InstallMarker? {
        if (!Files.exists(markerPath)) return null
        return runCatching {
            gson.fromJson(Files.readString(markerPath), InstallMarker::class.java)
        }.getOrNull()
    }

    private fun write(version: String, installDir: String) {
        runCatching {
            val marker = InstallMarker(
                version = version,
                installDir = installDir,
                installedAt = Instant.now().toString(),
            )
            val tmp = storageDir.resolve("install-marker.json.tmp.${UUID.randomUUID()}")
            Files.writeString(tmp, gson.toJson(marker))
            Files.move(tmp, markerPath, StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING)
        }
    }

    companion object {
        fun isNewerVersion(candidate: String, previous: String): Boolean {
            val c = parseSemver(candidate) ?: return false
            val p = parseSemver(previous) ?: return false
            if (c.first != p.first) return c.first > p.first
            if (c.second != p.second) return c.second > p.second
            return c.third > p.third
        }

        private fun parseSemver(raw: String): Triple<Int, Int, Int>? {
            val core = raw.trim().substringBefore('-')
            if (core.isEmpty()) return null
            val parts = core.split('.')
            if (parts.size !in 2..4) return null
            val major = parts[0].toIntOrNull() ?: return null
            val minor = parts[1].toIntOrNull() ?: return null
            val patch = if (parts.size >= 3) (parts[2].toIntOrNull() ?: return null) else 0
            return Triple(major, minor, patch)
        }

        private fun normalizeDir(dir: String): String =
            dir.trim().trimEnd('\\', '/')
    }
}
