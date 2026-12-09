package app.myruntime.core

import com.google.gson.JsonParser
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import java.nio.file.Files
import java.nio.file.Path
import java.time.Instant

class SharedFixturesTest {
    private fun fixturePath(name: String): Path {
        var dir: Path? = Path.of("").toAbsolutePath()
        while (dir != null) {
            val candidate = dir.resolve("packages/tracking-core/fixtures/$name")
            if (Files.exists(candidate)) return candidate
            dir = dir.parent
        }
        error("Shared fixture not found: $name")
    }

    @Test
    fun wireEventsFixture_trustRulesMatch() {
        val root = JsonParser.parseString(Files.readString(fixturePath("wire-events.json"))).asJsonObject
        for (url in root.getAsJsonArray("trustedSupabaseUrls")) {
            assertTrue(TrustRules.isTrustedSupabaseUrl(url.asString))
        }
        for (url in root.getAsJsonArray("untrustedSupabaseUrls")) {
            assertFalse(TrustRules.isTrustedSupabaseUrl(url.asString))
        }
    }

    @Test
    fun queueIsolationFixture_isolatesPoisonEvent() {
        val root = JsonParser.parseString(Files.readString(fixturePath("queue-isolation.json"))).asJsonObject
        val poisonId = root.get("poisonId").asString
        val batch = root.getAsJsonArray("batch").map {
            val o = it.asJsonObject
            ActivityEvent(id = o.get("id").asString, occurredAt = o.get("occurredAt").asString)
        }

        val result = OwnerScopedQueue.sendBatchWithIsolation(
            batch = batch,
            send = { items ->
                if (items.any { it.id == poisonId }) throw IllegalArgumentException("400")
                items.map { it.id }
            },
            isPermanentRejection = { it is IllegalArgumentException },
        )

        val expectedAcked = root.getAsJsonArray("expectedAckedIds").map { it.asString }.sorted()
        val expectedRejected = root.getAsJsonArray("expectedRejectedIds").map { it.asString }
        assertNull(result.error)
        assertEquals(expectedAcked, result.acked.sorted())
        assertEquals(expectedRejected, result.rejected.map { it.id })
    }

    @Test
    fun ownerScopingFixture_AT3_isolatesAccountsAndResumesOnRepair() {
        val root = JsonParser.parseString(Files.readString(fixturePath("owner-scoping.json"))).asJsonObject
        val a = root.getAsJsonObject("ownerA")
        val b = root.getAsJsonObject("ownerB")
        val ownerA = OwnerKey(a.get("supabaseUrl").asString, a.get("teamId").asString, a.get("ownerUserId").asString)
        val ownerB = OwnerKey(b.get("supabaseUrl").asString, b.get("teamId").asString, b.get("ownerUserId").asString)

        val tmpDir = Files.createTempDirectory("runtime-as-test-")
        try {
            val q1 = OwnerScopedQueue(tmpDir)
            for (id in root.getAsJsonArray("ownerAEventIds")) {
                q1.enqueue(ownerA, ActivityEvent(id = id.asString, occurredAt = "2026-12-09T04:30:00.000Z"))
            }
            val q2 = OwnerScopedQueue(tmpDir)
            assertEquals(0, q2.depth(ownerB))
            assertEquals(5, q2.depth(ownerA))
            val batch = q2.peek(ownerA)
            q2.commitResults(ownerA, batch.map { it.id }, emptyList())
            assertEquals(0, q2.depth(ownerA))
        } finally {
            tmpDir.toFile().deleteRecursively()
        }
    }

    @Test
    fun flutterProjectResolver_AT2_dartAndNativeAndroidMapToSameProjectAndIgnoreGenerated() {
        val tmp = Files.createTempDirectory("runtime-flutter-test-")
        try {
            Files.writeString(tmp.resolve("pubspec.yaml"), "name: shop_mobile\n")
            val dartFile = Files.createDirectories(tmp.resolve("lib")).resolve("main.dart")
            val ktFile = Files.createDirectories(tmp.resolve("android/app/src/main/kotlin")).resolve("MainActivity.kt")
            Files.writeString(dartFile, "void main() {}")
            Files.writeString(ktFile, "class MainActivity")

            val resolver = FlutterProjectResolver(
                projectsByName = mapOf("shop_mobile" to ("proj-flutter-uuid" to "Shop Mobile")),
            )
            val rDart = resolver.resolve(dartFile)
            val rKt = resolver.resolve(ktFile)

            assertEquals("proj-flutter-uuid", rDart.projectId)
            assertEquals("proj-flutter-uuid", rKt.projectId)
            assertTrue(FlutterProjectResolver.isIgnoredGeneratedOrBuildPath(tmp.resolve("lib/models/user.g.dart").toString()))
            assertTrue(FlutterProjectResolver.isIgnoredGeneratedOrBuildPath(tmp.resolve("build/app/outputs/app.apk").toString()))
            assertFalse(FlutterProjectResolver.isIgnoredGeneratedOrBuildPath(dartFile.toString()))

            // Idle emulator: no activity for 20m stops session after 15m idle threshold
            val emitted = mutableListOf<ActivityEvent>()
            val tracker = ActivityTracker({ emitted.add(it) }, idleMinutes = 15)
            val t0 = Instant.parse("2026-12-09T04:30:00Z")
            tracker.recordActivity("proj-flutter-uuid", "dart", t0)
            tracker.checkIdle(t0.plusSeconds(20 * 60))
            assertFalse(tracker.isActive())
            assertEquals("context_stop", emitted.last().type)
        } finally {
            tmp.toFile().deleteRecursively()
        }
    }
}
