package app.myruntime.core

import com.sun.net.httpserver.HttpServer
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotEquals
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.URI
import java.net.http.HttpClient
import java.net.http.HttpRequest
import java.net.http.HttpResponse
import java.nio.file.Files
import java.nio.file.Path
import java.time.Duration
import java.time.Instant
import java.util.concurrent.CompletableFuture
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

class StabilizationRegressionTest {
    private fun createGitRepo(parent: Path, folderName: String, originUrl: String? = null): Path {
        val repoDir = Files.createDirectories(parent.resolve(folderName))
        val gitDir = Files.createDirectories(repoDir.resolve(".git"))
        if (originUrl != null) {
            Files.writeString(
                gitDir.resolve("config"),
                "[core]\n\trepositoryformatversion = 0\n[remote \"origin\"]\n\turl = $originUrl\n",
            )
        }
        return repoDir
    }

    // -------------------------------------------------------------------------
    // 2. Automatic project assignment tests
    // -------------------------------------------------------------------------

    @Test
    fun flutterRepo_dartAndNativeAndroid_ResolveToSameFlutterRepoProject() {
        val root = Files.createTempDirectory("rt-as-flutter-")
        try {
            val repo = createGitRepo(root, "local-dir", "https://github.com/acme/ShopFlutter.git")
            Files.writeString(repo.resolve("pubspec.yaml"), "name: shop_mobile\n")
            val dartFile = Files.createDirectories(repo.resolve("lib")).resolve("main.dart")
            val ktFile = Files.createDirectories(repo.resolve("android/app/src/main/kotlin")).resolve("MainActivity.kt")
            Files.writeString(dartFile, "void main() {}")
            Files.writeString(ktFile, "class MainActivity")

            val owner = OwnerKey("https://example.supabase.co", "team-1", "user-1")
            val coordinator = ProjectAssignmentCoordinator()
            coordinator.setOwner(owner)

            val initial = coordinator.resolveLocal(dartFile)
            assertNull(initial.projectId)
            assertEquals("ShopFlutter", initial.repoName)

            val ensured = coordinator.ensureProject(owner, initial.repoName!!) { name ->
                ProjectRef("proj-flutter-1", name)
            }
            assertNotNull(ensured)

            val rDart = coordinator.resolveLocal(dartFile)
            val rKt = coordinator.resolveLocal(ktFile)
            assertEquals("proj-flutter-1", rDart.projectId)
            assertEquals("proj-flutter-1", rKt.projectId)
            assertEquals("ShopFlutter", rDart.label)
            assertEquals("ShopFlutter", rKt.label)
        } finally {
            root.toFile().deleteRecursively()
        }
    }

    @Test
    fun switchBetweenTwoRepos_AndConcurrentEnsure_NoDuplicates() {
        val root = Files.createTempDirectory("rt-as-two-")
        try {
            val repoA = createGitRepo(root, "AppA", "git@github.com:acme/FlutterA.git")
            val repoB = createGitRepo(root, "AppB", "https://github.com/acme/FlutterB.git")
            val fileA = Files.createDirectories(repoA.resolve("lib")).resolve("main.dart")
            val fileB = Files.createDirectories(repoB.resolve("lib")).resolve("main.dart")
            Files.writeString(fileA, "")
            Files.writeString(fileB, "")

            val owner = OwnerKey("https://example.supabase.co", "team-1", "user-1")
            val coordinator = ProjectAssignmentCoordinator()
            coordinator.setOwner(owner)

            val entered = CountDownLatch(1)
            val release = CountDownLatch(1)
            val callsForA = AtomicInteger(0)

            val pool = Executors.newFixedThreadPool(2)
            try {
                val f1 = pool.submit<ProjectRef?> {
                    coordinator.ensureProject(owner, "FlutterA") { name ->
                        callsForA.incrementAndGet()
                        entered.countDown()
                        release.await(5, TimeUnit.SECONDS)
                        ProjectRef("proj-fa", name)
                    }
                }
                assertTrue(entered.await(5, TimeUnit.SECONDS))
                val f2 = pool.submit<ProjectRef?> {
                    coordinator.ensureProject(owner, "FlutterA") { name ->
                        callsForA.incrementAndGet()
                        ProjectRef("proj-fa-dup", name)
                    }
                }
                Thread.sleep(50)
                release.countDown()

                assertEquals("proj-fa", f1.get(5, TimeUnit.SECONDS)?.id)
                assertEquals("proj-fa", f2.get(5, TimeUnit.SECONDS)?.id)
                assertEquals(1, callsForA.get())
            } finally {
                pool.shutdownNow()
            }

            coordinator.ensureProject(owner, "FlutterB") { name -> ProjectRef("proj-fb", name) }
            val rA = coordinator.resolveLocal(fileA)
            val rB = coordinator.resolveLocal(fileB)
            assertEquals("proj-fa", rA.projectId)
            assertEquals("proj-fb", rB.projectId)
            assertNotEquals(rA.projectId, rB.projectId)
        } finally {
            root.toFile().deleteRecursively()
        }
    }

    @Test
    fun folderWithoutGit_RemainsUnassigned() {
        val root = Files.createTempDirectory("rt-as-nogit-")
        try {
            val file = Files.createDirectories(root.resolve("lib")).resolve("main.dart")
            Files.writeString(file, "")

            val resolved = FlutterProjectResolver().resolve(file)
            assertNull(resolved.gitRoot)
            assertNull(resolved.repoName)
            assertNull(resolved.projectId)
            assertEquals("Unassigned", resolved.label)
        } finally {
            root.toFile().deleteRecursively()
        }
    }

    @Test
    fun offlineInUncachedRepo_RetriesAfterDelay_EarlierEventsRemainUnassigned() {
        val root = Files.createTempDirectory("rt-as-offline-")
        try {
            val repo = createGitRepo(root, "OfflineApp", "https://github.com/acme/OfflineApp.git")
            val file = Files.createDirectories(repo.resolve("lib")).resolve("main.dart")
            Files.writeString(file, "")

            var now = Instant.parse("2026-12-10T04:00:00Z")
            val owner = OwnerKey("https://example.supabase.co", "team-1", "user-1")
            val coordinator = ProjectAssignmentCoordinator(clock = { now }, retryDelay = Duration.ofSeconds(60))
            coordinator.setOwner(owner)

            val events = mutableListOf<ActivityEvent>()
            val tracker = ActivityTracker({ events.add(it) })

            var online = false
            var attempts = 0
            val remote: (String) -> ProjectRef? = { name ->
                attempts++
                if (!online) error("Offline")
                ProjectRef("proj-offline-as", name)
            }

            val r0 = coordinator.resolveLocal(file)
            assertNull(coordinator.ensureProject(owner, r0.repoName!!, remote))
            assertEquals(1, attempts)
            tracker.recordActivity(r0.projectId, "dart", now)

            now = now.plusSeconds(30)
            online = true
            assertNull(coordinator.ensureProject(owner, r0.repoName!!, remote))
            assertEquals(1, attempts)

            now = now.plusSeconds(31)
            val resolved = coordinator.ensureProject(owner, r0.repoName!!, remote)
            assertEquals("proj-offline-as", resolved?.id)
            assertEquals(2, attempts)

            val r61 = coordinator.resolveLocal(file)
            assertEquals("proj-offline-as", r61.projectId)
            tracker.recordActivity(r61.projectId, "dart", now)

            assertTrue(events.any { it.type == "context_start" && it.projectId == null })
            assertTrue(events.any { it.type == "context_start" && it.projectId == "proj-offline-as" })
            assertEquals("proj-offline-as", events.last().projectId)
        } finally {
            root.toFile().deleteRecursively()
        }
    }

    @Test
    fun accountSwitch_ClearsCacheAndDiscardsInFlightOldOwnerResult() {
        val root = Files.createTempDirectory("rt-as-acct-")
        try {
            val repo = createGitRepo(root, "SharedFlutter", "https://github.com/acme/SharedFlutter.git")
            val file = Files.createDirectories(repo.resolve("lib")).resolve("main.dart")
            Files.writeString(file, "")

            val ownerA = OwnerKey("https://example.supabase.co", "team-1", "member-a")
            val ownerB = OwnerKey("https://example.supabase.co", "team-1", "member-b")
            val coordinator = ProjectAssignmentCoordinator()
            coordinator.setOwner(ownerA)

            val entered = CountDownLatch(1)
            val release = CountDownLatch(1)
            val pool = Executors.newSingleThreadExecutor()
            try {
                val slowA = pool.submit<ProjectRef?> {
                    coordinator.ensureProject(ownerA, "SharedFlutter") { name ->
                        entered.countDown()
                        release.await(5, TimeUnit.SECONDS)
                        ProjectRef("proj-owned-by-A", name)
                    }
                }
                assertTrue(entered.await(5, TimeUnit.SECONDS))

                // Switch to Member B while Member A's request is still in flight
                coordinator.setOwner(ownerB)
                release.countDown()
                assertNull(slowA.get(5, TimeUnit.SECONDS))
                assertNull(coordinator.resolveLocal(file).projectId)

                val projB = coordinator.ensureProject(ownerB, "SharedFlutter") { name ->
                    ProjectRef("proj-owned-by-B", name)
                }
                assertEquals("proj-owned-by-B", projB?.id)
                assertEquals("proj-owned-by-B", coordinator.resolveLocal(file).projectId)
            } finally {
                pool.shutdownNow()
            }
        } finally {
            root.toFile().deleteRecursively()
        }
    }

    // -------------------------------------------------------------------------
    // 3. Time calculation tests (controllable clock)
    // -------------------------------------------------------------------------

    @Test
    fun activeSessionSixMinutes_MidwayTodaySummaryRefresh_SmoothWithoutDoubleCountOrDrop() {
        val t0 = Instant.parse("2026-12-10T04:30:00Z")
        val emitted = mutableListOf<ActivityEvent>()
        val tracker = ActivityTracker({ emitted.add(it) }, idleMinutes = 15)

        for (s in 0..360 step 30) {
            tracker.recordActivity("proj-a", "dart", t0.plusSeconds(s.toLong()))
        }

        val heartbeats = emitted.filter { it.type == "heartbeat" }.map { Instant.parse(it.occurredAt) }
        assertEquals(
            listOf(t0, t0.plusSeconds(120), t0.plusSeconds(240), t0.plusSeconds(360)),
            heartbeats,
        )

        val effectiveWm = TodayWatermarkCalculator.resolveEffectiveWatermark(
            serverLastEventAt = null,
            serverAsOf = t0.plusSeconds(180).toString(),
            lastAckedBeforeFetch = t0.plusSeconds(120),
        )
        assertEquals(t0.plusSeconds(120), effectiveWm)

        // At 3m (right after summary refresh): server 120s + live [2m, 3m] 60s = 180s
        val at3m = TodayWatermarkCalculator.computeDisplayedProjectSeconds(
            serverProjectSeconds = 120,
            serverWatermark = effectiveWm,
            unsyncedEventsForProject = emptyList(),
            sessionActive = true,
            sessionStartedAt = t0,
            now = t0.plusSeconds(180),
        )
        assertEquals(180, at3m)

        // At 5m with unsynced 4m heartbeat: server 120s + bridge [2m, 4m] 120s + tail [4m, 5m] 60s = 300s
        val unsynced4m = emitted.filter { Instant.parse(it.occurredAt) == t0.plusSeconds(240) }
        val at5m = TodayWatermarkCalculator.computeDisplayedProjectSeconds(
            serverProjectSeconds = 120,
            serverWatermark = effectiveWm,
            unsyncedEventsForProject = unsynced4m,
            sessionActive = true,
            sessionStartedAt = t0,
            now = t0.plusSeconds(300),
        )
        assertEquals(300, at5m)

        // At 6m after 4m synced (server 240s, watermark 4m): 240s + 120s = 360s exact
        val unsynced6m = emitted.filter { Instant.parse(it.occurredAt) == t0.plusSeconds(360) }
        val at6m = TodayWatermarkCalculator.computeDisplayedProjectSeconds(
            serverProjectSeconds = 240,
            serverWatermark = t0.plusSeconds(240),
            unsyncedEventsForProject = unsynced6m,
            sessionActive = true,
            sessionStartedAt = t0,
            now = t0.plusSeconds(360),
        )
        assertEquals(360, at6m)
    }

    @Test
    fun idleBeyond15Minutes_StopsAtExactLastActivity_WakeAddsZeroGap() {
        val t0 = Instant.parse("2026-12-10T04:30:00Z")
        val emitted = mutableListOf<ActivityEvent>()
        val tracker = ActivityTracker({ emitted.add(it) }, idleMinutes = 15)

        tracker.recordActivity("proj-flutter", "dart", t0)
        tracker.recordActivity("proj-flutter", "dart", t0.plusSeconds(180))
        tracker.recordActivity("proj-flutter", "kotlin", t0.plusSeconds(360))

        val countAt6m = emitted.size
        tracker.checkIdle(t0.plusSeconds(360 + 15 * 60 - 1))
        assertTrue(tracker.isActive())
        assertEquals(countAt6m, emitted.size)

        // 20 minutes idle emulator after last edit at t0+6m: stop occurs at exact t0+6m, NOT t0+26m!
        tracker.checkIdle(t0.plusSeconds(360 + 20 * 60))
        assertFalse(tracker.isActive())
        val stop = emitted.last()
        assertEquals("context_stop", stop.type)
        assertEquals("proj-flutter", stop.projectId)
        assertEquals(t0.plusSeconds(360), Instant.parse(stop.occurredAt))

        // Reopen/wake 2 hours later: fresh session, 0s added for unattended gap
        val wake = t0.plusSeconds(2 * 3600 + 360)
        tracker.recordActivity("proj-flutter", "dart", wake)
        assertTrue(tracker.isActive())
        val nextStart = emitted.first { it.type == "context_start" && Instant.parse(it.occurredAt) == wake }
        assertNotEquals(stop.sessionId, nextStart.sessionId)
    }

    @Test
    fun projectSwitch_AtoB_StopsAAtLastActivityAndStatusBarShowsBFirst() {
        val t0 = Instant.parse("2026-12-10T04:30:00Z")
        val emitted = mutableListOf<ActivityEvent>()
        val tracker = ActivityTracker({ emitted.add(it) }, idleMinutes = 15)

        tracker.recordActivity("proj-a", "dart", t0)
        tracker.recordActivity("proj-a", "dart", t0.plusSeconds(120))
        tracker.recordActivity("proj-a", "dart", t0.plusSeconds(240))

        tracker.recordActivity("proj-b", "dart", t0.plusSeconds(240))
        tracker.recordActivity("proj-b", "dart", t0.plusSeconds(360))
        tracker.recordActivity("proj-b", "dart", t0.plusSeconds(420))
        tracker.stopAtLastActivity()

        val stopA = emitted.single { it.type == "context_stop" && it.projectId == "proj-a" }
        val startB = emitted.single { it.type == "context_start" && it.projectId == "proj-b" }
        val stopB = emitted.single { it.type == "context_stop" && it.projectId == "proj-b" }

        assertEquals(t0.plusSeconds(240), Instant.parse(stopA.occurredAt))
        assertEquals(t0.plusSeconds(240), Instant.parse(startB.occurredAt))
        assertEquals(t0.plusSeconds(420), Instant.parse(stopB.occurredAt))
        assertNotEquals(stopA.sessionId, startB.sessionId)

        assertEquals(
            "ProjectB: 3 mins today (all 7 mins) | Synced",
            StatusBarText.build(true, "ProjectB", 180, 420, 0),
        )
    }

    @Test
    fun offlineRestartAndLostAck_PreservesTimestampsProjectIdsAndDeduplicates() {
        val tmpDir = Files.createTempDirectory("rt-as-lostack-")
        try {
            val owner = OwnerKey("https://example.supabase.co", "team-1", "user-1")
            val q1 = OwnerScopedQueue(tmpDir)
            q1.enqueue(owner, ActivityEvent("ev-1", "2026-12-10T04:30:00Z", "editor", "context_start", "proj-a", "dart", "s1"))
            q1.enqueue(owner, ActivityEvent("ev-2", "2026-12-10T04:32:00Z", "editor", "heartbeat", "proj-a", "dart", "s1"))

            // Restart with fresh queue instance
            val q2 = OwnerScopedQueue(tmpDir)
            assertEquals(2, q2.depth(owner))

            val serverStored = linkedMapOf<String, ActivityEvent>()
            var attempt = 0
            val ingest: (List<ActivityEvent>) -> List<String> = { items ->
                attempt++
                for (item in items) serverStored[item.id] = item
                if (attempt == 1) throw RuntimeException("Lost ack after server stored batch")
                items.map { it.id }
            }

            val r1 = OwnerScopedQueue.sendBatchWithIsolation(q2.peek(owner), ingest) { false }
            assertNotNull(r1.error)
            assertEquals(2, q2.depth(owner))

            val r2 = OwnerScopedQueue.sendBatchWithIsolation(q2.peek(owner), ingest) { false }
            assertNull(r2.error)
            q2.commitResults(owner, r2.acked, emptyList())

            assertEquals(0, q2.depth(owner))
            assertEquals(2, serverStored.size)
            assertEquals("2026-12-10T04:30:00Z", serverStored["ev-1"]?.occurredAt)
            assertEquals("proj-a", serverStored["ev-1"]?.projectId)
            assertEquals("2026-12-10T04:32:00Z", serverStored["ev-2"]?.occurredAt)
            assertEquals("proj-a", serverStored["ev-2"]?.projectId)
        } finally {
            tmpDir.toFile().deleteRecursively()
        }
    }

    // -------------------------------------------------------------------------
    // 4. Loopback sign-in and in-place upgrade preservation
    // -------------------------------------------------------------------------

    @Test
    fun loopbackSignInProtocol_ValidatesStateAndTrustedHost_OverRealLoopbackHttp() {
        val url = LoopbackSignInProtocol.buildConnectUrl(
            "https://myruntime.vercel.app",
            "Android Studio @ DEV",
            "http://127.0.0.1:52345/runtime-signin/",
            "state-xyz",
            "0.1.3",
        )
        assertTrue(url.contains("clientApp=android_studio"))
        assertTrue(url.contains("clientVersion=0.1.3"))

        val (badState, badStateErr) = LoopbackSignInProtocol.validateCallback(
            "/runtime-signin/",
            mapOf("state" to "wrong", "token" to "t", "supabaseUrl" to "https://demo.supabase.co", "teamId" to "t1", "ownerUserId" to "u1"),
            "state-xyz",
        )
        assertNull(badState)
        assertNotNull(badStateErr)

        val (badHost, badHostErr) = LoopbackSignInProtocol.validateCallback(
            "/runtime-signin/",
            mapOf("state" to "state-xyz", "token" to "t", "supabaseUrl" to "https://evil.example.com", "teamId" to "t1", "ownerUserId" to "u1"),
            "state-xyz",
        )
        assertNull(badHost)
        assertTrue(badHostErr!!.contains("untrusted", ignoreCase = true))

        // Real loopback HTTP round-trip on 127.0.0.1 ephemeral port
        val server = HttpServer.create(InetSocketAddress(InetAddress.getLoopbackAddress(), 0), 0)
        val received = CompletableFuture<DeviceSession?>()
        server.createContext(LoopbackSignInProtocol.CALLBACK_PATH) { ex ->
            val params = LoopbackSignInProtocol.parseQuery(ex.requestURI.rawQuery ?: "")
            val (sess, _) = LoopbackSignInProtocol.validateCallback(ex.requestURI.path, params, "state-xyz")
            ex.sendResponseHeaders(if (sess != null) 200 else 400, -1)
            ex.close()
            received.complete(sess)
        }
        server.start()
        try {
            val port = server.address.port
            val req = HttpRequest.newBuilder()
                .uri(URI.create("http://127.0.0.1:$port/runtime-signin/?state=state-xyz&token=as-tok&supabaseUrl=https%3A%2F%2Fdemo.supabase.co&teamId=team-1&ownerUserId=user-1&deviceId=dev-2"))
                .GET()
                .build()
            val resp = HttpClient.newHttpClient().send(req, HttpResponse.BodyHandlers.discarding())
            assertEquals(200, resp.statusCode())

            val session = received.get(5, TimeUnit.SECONDS)
            assertNotNull(session)
            assertEquals("as-tok", session?.token)
            assertEquals("user-1", session?.ownerUserId)
        } finally {
            server.stop(0)
        }
    }

    @Test
    fun inPlaceUpgrade_012To013_PreservesSession() {
        val dir = Files.createTempDirectory("rt-as-upg-")
        try {
            val store = InstallMarkerStore(dir)
            assertFalse(store.shouldForceResignIn(hasSession = false, "0.1.2", "/plugins/runtime-0.1.2"))
            assertFalse(store.shouldForceResignIn(hasSession = true, "0.1.3", "/plugins/runtime-0.1.3"))
        } finally {
            dir.toFile().deleteRecursively()
        }
    }

    // -------------------------------------------------------------------------
    // 5. Regressions for Android Studio Unassigned & Timer-at-0 bugs
    // -------------------------------------------------------------------------

    @Test
    fun openingAndroidSubdirDirectly_ResolvesEnclosingFlutterGitRepo_AndNotUnassignedAfterSignIn() {
        val base = Files.createTempDirectory("rt-as-android-subdir-")
        try {
            val repoRoot = createGitRepo(base, "flutter-parent", "https://github.com/acme/fleet-flutter.git")
            Files.writeString(repoRoot.resolve("pubspec.yaml"), "name: fleet_flutter\n")
            val androidDir = repoRoot.resolve("android")
            val mainActivity = androidDir.resolve("app/src/main/kotlin/MainActivity.kt")
            val mainDart = repoRoot.resolve("lib/main.dart")
            Files.createDirectories(mainActivity.parent)
            Files.createDirectories(mainDart.parent)
            Files.writeString(mainActivity, "class MainActivity {}")
            Files.writeString(mainDart, "void main() {}")

            val coord = ProjectAssignmentCoordinator()

            // Initial lookup BEFORE sign-in (owner == null): discovers repoName, does not cache Unassigned
            val beforeSignInAndroid = coord.resolveLocal(androidDir)
            val beforeSignInRoot = coord.resolveLocal(repoRoot)
            assertNull(beforeSignInAndroid.projectId)
            assertEquals("fleet-flutter", beforeSignInAndroid.repoName)
            assertEquals(repoRoot.toAbsolutePath().normalize(), beforeSignInAndroid.gitRoot)
            assertEquals(beforeSignInRoot.repoName, beforeSignInAndroid.repoName)

            // Sign in and ensure project without restarting
            val owner = OwnerKey("https://example.supabase.co", "team-1", "dev-1")
            coord.setOwner(owner)
            val created = coord.ensureProject(owner, beforeSignInAndroid.repoName!!) { name ->
                ProjectRef("proj-fleet", name)
            }
            assertNotNull(created)

            // Both opening android/ directly and editing Dart/Kotlin files resolve to the same project
            val resolvedAndroidDir = coord.resolveLocal(androidDir)
            val resolvedActivity = coord.resolveLocal(mainActivity)
            val resolvedDart = coord.resolveLocal(mainDart)
            assertEquals("proj-fleet", resolvedAndroidDir.projectId)
            assertEquals("fleet-flutter", resolvedAndroidDir.label)
            assertEquals("proj-fleet", resolvedActivity.projectId)
            assertEquals("proj-fleet", resolvedDart.projectId)
        } finally {
            base.toFile().deleteRecursively()
        }
    }

    @Test
    fun gitWorktreeCommondir_ResolvesRemoteOriginRepoName() {
        val base = Files.createTempDirectory("rt-as-worktree-")
        try {
            val commonGit = base.resolve("main-repo/.git")
            val worktreeGitDir = commonGit.resolve("worktrees/feat-branch")
            Files.createDirectories(worktreeGitDir)
            Files.writeString(
                commonGit.resolve("config"),
                """
                [remote "origin"]
                    url = git@github.com:acme/worktree-flutter.git
                """.trimIndent(),
            )
            Files.writeString(worktreeGitDir.resolve("commondir"), "../..\n")

            val worktreeRoot = base.resolve("wt-checkout")
            val mainDart = worktreeRoot.resolve("lib/main.dart")
            Files.createDirectories(mainDart.parent)
            Files.writeString(worktreeRoot.resolve(".git"), "gitdir: ${worktreeGitDir.toAbsolutePath()}\n")
            Files.writeString(worktreeRoot.resolve("pubspec.yaml"), "name: wt_app\n")
            Files.writeString(mainDart, "void main() {}")

            val resolved = FlutterProjectResolver().resolve(mainDart)
            assertEquals(worktreeRoot.toAbsolutePath().normalize(), resolved.gitRoot)
            assertEquals("worktree-flutter", resolved.repoName)
        } finally {
            base.toFile().deleteRecursively()
        }
    }

    @Test
    fun zeroServerSummaryWithoutLastEventAt_DoesNotOverwriteActiveLocalTimer() {
        val t0 = Instant.parse("2026-12-10T05:00:00Z")
        val emitted = mutableListOf<ActivityEvent>()
        val tracker = ActivityTracker({ emitted.add(it) }, idleMinutes = 15)

        // User edits for 3 minutes before any event is acked (or server still reports codingSeconds=0)
        for (s in 0..180 step 30) {
            tracker.recordActivity("proj-flutter", "dart", t0.plusSeconds(s.toLong()))
        }

        // Production today-summary without lastEventAt returns codingSeconds=0 and asOf=now
        val wm = TodayWatermarkCalculator.resolveEffectiveWatermark(
            serverLastEventAt = null,
            serverAsOf = t0.plusSeconds(180).toString(),
            lastAckedBeforeFetch = null,
            serverCodingSeconds = 0,
        )
        assertNull(wm)

        val displayed = TodayWatermarkCalculator.computeDisplayedProjectSeconds(
            serverProjectSeconds = 0,
            serverWatermark = wm,
            unsyncedEventsForProject = emitted,
            sessionActive = true,
            sessionStartedAt = t0,
            now = t0.plusSeconds(180),
        )
        assertEquals(180, displayed)
        assertEquals(
            "fleet-flutter: 3 mins today (all 3 mins) | Pending ${emitted.size}",
            StatusBarText.build(true, "fleet-flutter", displayed, displayed, emitted.size),
        )
    }

    @Test
    fun pendingProjectResolution_PreservesUnassignedActivity_ThenAttributesSubsequentEvents() {
        val t0 = Instant.parse("2026-12-10T05:00:00Z")
        val emitted = mutableListOf<ActivityEvent>()
        val tracker = ActivityTracker({ emitted.add(it) }, idleMinutes = 15)

        // First 2 minutes while POST /projects is pending or offline -> Unassigned (projectId=null)
        tracker.recordActivity(null, "dart", t0)
        tracker.recordActivity(null, "dart", t0.plusSeconds(120))

        // Project resolves at t0+120s -> subsequent 4 minutes attributed to proj-flutter
        tracker.recordActivity("proj-flutter", "dart", t0.plusSeconds(120))
        tracker.recordActivity("proj-flutter", "kotlin", t0.plusSeconds(240))
        tracker.recordActivity("proj-flutter", "dart", t0.plusSeconds(360))

        val unassignedEvents = emitted.filter { it.projectId == null }
        val projectEvents = emitted.filter { it.projectId == "proj-flutter" }
        assertTrue(unassignedEvents.any { it.type == "context_start" })
        assertTrue(unassignedEvents.any { it.type == "context_stop" })
        assertTrue(projectEvents.any { it.type == "context_start" })
        assertEquals(3, projectEvents.count { it.type == "heartbeat" })

        val unassignedSec = TodayWatermarkCalculator.computeDisplayedProjectSeconds(
            serverProjectSeconds = 0,
            serverWatermark = null,
            unsyncedEventsForProject = unassignedEvents,
            sessionActive = false,
            sessionStartedAt = null,
            now = t0.plusSeconds(360),
        )
        val projectSec = TodayWatermarkCalculator.computeDisplayedProjectSeconds(
            serverProjectSeconds = 0,
            serverWatermark = null,
            unsyncedEventsForProject = projectEvents,
            sessionActive = true,
            sessionStartedAt = tracker.sessionStartedAt,
            now = t0.plusSeconds(360),
        )
        assertEquals(120, unassignedSec)
        assertEquals(240, projectSec)
    }
}
