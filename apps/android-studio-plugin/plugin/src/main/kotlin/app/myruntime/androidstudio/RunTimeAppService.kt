package app.myruntime.androidstudio

import app.myruntime.core.ActivityTracker
import app.myruntime.core.DeviceAuthException
import app.myruntime.core.DeviceSession
import app.myruntime.core.FlutterProjectResolver
import app.myruntime.core.GitMilestones
import app.myruntime.core.IngestHttpException
import app.myruntime.core.InstallMarkerStore
import app.myruntime.core.OwnerKey
import app.myruntime.core.OwnerScopedQueue
import app.myruntime.core.ProjectAssignmentCoordinator
import app.myruntime.core.ProtocolConstants
import app.myruntime.core.ResolvedFlutterProject
import app.myruntime.core.RuntimeApiClient
import app.myruntime.core.StatusBarText
import app.myruntime.core.TodaySummaryProject
import app.myruntime.core.TodayWatermarkCalculator
import com.google.gson.Gson
import com.intellij.credentialStore.CredentialAttributes
import com.intellij.credentialStore.Credentials
import com.intellij.credentialStore.generateServiceName
import com.intellij.execution.ExecutionListener
import com.intellij.execution.ExecutionManager
import com.intellij.execution.process.ProcessHandler
import com.intellij.execution.runners.ExecutionEnvironment
import com.intellij.ide.BrowserUtil
import com.intellij.ide.passwordSafe.PasswordSafe
import com.intellij.ide.plugins.DynamicPluginListener
import com.intellij.ide.plugins.IdeaPluginDescriptor
import com.intellij.ide.plugins.PluginManagerCore
import com.intellij.notification.NotificationAction
import com.intellij.notification.NotificationGroupManager
import com.intellij.notification.NotificationType
import com.intellij.openapi.Disposable
import com.intellij.openapi.actionSystem.AnAction
import com.intellij.openapi.actionSystem.AnActionEvent
import com.intellij.openapi.actionSystem.ex.AnActionListener
import com.intellij.openapi.application.ApplicationManager
import com.intellij.openapi.application.PathManager
import com.intellij.openapi.command.CommandProcessor
import com.intellij.openapi.components.Service
import com.intellij.openapi.diagnostic.Logger
import com.intellij.openapi.editor.Document
import com.intellij.openapi.editor.EditorFactory
import com.intellij.openapi.editor.event.DocumentEvent
import com.intellij.openapi.editor.event.DocumentListener
import com.intellij.openapi.extensions.PluginId
import com.intellij.openapi.fileEditor.FileDocumentManager
import com.intellij.openapi.fileEditor.FileDocumentManagerListener
import com.intellij.openapi.fileEditor.FileEditorManager
import com.intellij.openapi.fileEditor.FileEditorManagerEvent
import com.intellij.openapi.fileEditor.FileEditorManagerListener
import com.intellij.openapi.project.Project
import com.intellij.openapi.project.ProjectLocator
import com.intellij.openapi.project.ProjectManager
import com.intellij.openapi.startup.ProjectActivity
import com.intellij.openapi.wm.StatusBar
import com.intellij.openapi.wm.StatusBarWidget
import com.intellij.openapi.wm.StatusBarWidgetFactory
import com.intellij.openapi.wm.WindowManager
import com.intellij.util.Consumer
import java.awt.event.MouseEvent
import java.net.InetAddress
import java.nio.file.Path
import java.time.Duration
import java.time.Instant
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

private data class WindowProjectState(
    val lastFilePath: String?,
    val projectId: String?,
    val label: String,
)

@Service(Service.Level.APP)
class RunTimeAppService : Disposable {
    private val runtimeDir = Path.of(PathManager.getSystemPath(), "runtime")
    private val queue = OwnerScopedQueue(runtimeDir.resolve("queues"))
    private val installMarker = InstallMarkerStore(runtimeDir)
    private val api = RuntimeApiClient()
    private val gson = Gson()
    private val sessionAttr = CredentialAttributes(generateServiceName("RunTime", "DeviceSession"))
    private val projects = ProjectAssignmentCoordinator()

    // Track resolved project per open IntelliJ/Android Studio window so two windows show their own repo.
    private val windowStates = ConcurrentHashMap<Project, WindowProjectState>()

    @Volatile
    private var todayProjects: List<TodaySummaryProject> = emptyList()

    @Volatile
    private var summaryWatermark: Instant? = null

    private val projectSummaryWatermarks = ConcurrentHashMap<String, Instant>()

    @Volatile
    private var lastAckedEventAt: Instant? = null

    private val lastAckedByProject = ConcurrentHashMap<String, Instant>()

    @Volatile
    private var session: DeviceSession? = null

    @Volatile
    private var todaySeconds: Int = 0

    @Volatile
    private var lastSummaryAt: Instant = Instant.EPOCH

    private val signInInProgress = AtomicBoolean(false)
    private val signInPromptShown = AtomicBoolean(false)

    private val scheduler = Executors.newSingleThreadScheduledExecutor { r ->
        Thread(r, "runtime-android-studio-sync").apply { isDaemon = true }
    }

    private val tracker = ActivityTracker(
        onEvent = { ev ->
            session?.let { active ->
                queue.enqueue(active.toOwnerKey(), ev)
                updateAllStatusBars()
            }
        },
        idleMinutes = ProtocolConstants.DEFAULT_IDLE_MINUTES,
    )

    init {
        session = loadSavedSession()

        // Match VS Code / Cursor / Visual Studio behavior:
        // uninstall + reinstall forces Sign In, while in-place plugin update preserves login.
        val pluginDir = PluginManagerCore.getPlugin(PluginId.getId(PLUGIN_ID))?.pluginPath?.toString().orEmpty()
        if (installMarker.shouldForceResignIn(session != null, CLIENT_VERSION, pluginDir)) {
            clearSession()
        } else {
            projects.setOwner(session?.toOwnerKey())
            session?.let { refreshCatalogInBackground(it) }
        }

        // Listen for dynamic plugin unload: isUpdate == false means explicit uninstall.
        ApplicationManager.getApplication().messageBus.connect(this).subscribe(
            DynamicPluginListener.TOPIC,
            object : DynamicPluginListener {
                override fun beforePluginUnload(pluginDescriptor: IdeaPluginDescriptor, isUpdate: Boolean) {
                    if (pluginDescriptor.pluginId.idString == PLUGIN_ID && !isUpdate) {
                        clearSession()
                        installMarker.clear()
                    }
                }
            },
        )

        scheduler.scheduleWithFixedDelay({ flushSafely() }, 5, 15, TimeUnit.SECONDS)
        scheduler.scheduleWithFixedDelay({ refreshStatusSafely() }, 2, 15, TimeUnit.SECONDS)
    }

    fun isSignedIn(): Boolean = session != null

    fun saveSession(deviceSession: DeviceSession) {
        val previousPaths = windowStates.mapValues { it.value.lastFilePath }
        session = deviceSession
        resetOwnerState(deviceSession.toOwnerKey())
        PasswordSafe.instance.set(sessionAttr, Credentials(deviceSession.deviceId, gson.toJson(deviceSession)))
        LOG.info("RunTime $CLIENT_VERSION signed in (device=${deviceSession.deviceId}, team=${deviceSession.teamId}).")
        refreshCatalogInBackground(deviceSession)
        reResolveOpenWindows(previousPaths)
        updateAllStatusBars()
    }

    fun clearSession() {
        session = null
        resetOwnerState(null)
        PasswordSafe.instance.set(sessionAttr, null)
        updateAllStatusBars()
    }

    fun statusText(project: Project? = null): String {
        val active = session
        if (active == null) {
            return StatusBarText.build(false, null, 0, 0, 0)
        }
        val owner = active.toOwnerKey()
        val pending = queue.depth(owner)
        val unsynced = queue.peek(owner, ProtocolConstants.INGEST_BATCH_MAX)

        val state = project?.let { windowStates[it] } ?: windowStates.values.firstOrNull()
        val currentProjectId = state?.projectId
        val currentLabel = state?.label ?: "Unassigned"

        val now = Instant.now()
        val trackerActive = tracker.isActive()
        val liveEnd = tracker.lastActivityAt() ?: now
        val activeForCurrent = trackerActive && sameProject(tracker.currentProjectId(), currentProjectId)

        val serverProjSec = sumProjectSeconds(todayProjects, currentProjectId)
        val projWatermark = if (serverProjSec > 0) {
            projectSummaryWatermarks[projectKey(currentProjectId)] ?: summaryWatermark
        } else {
            projectSummaryWatermarks[projectKey(currentProjectId)]
        }
        val unsyncedForProject = unsynced.filter { sameProject(it.projectId, currentProjectId) }

        val projectSeconds = TodayWatermarkCalculator.computeDisplayedProjectSeconds(
            serverProjectSeconds = serverProjSec,
            serverWatermark = projWatermark,
            unsyncedEventsForProject = unsyncedForProject,
            sessionActive = activeForCurrent,
            sessionStartedAt = if (activeForCurrent) tracker.sessionStartedAt else null,
            now = liveEnd,
        )

        val totalSeconds = maxOf(
            projectSeconds,
            TodayWatermarkCalculator.computeDisplayedProjectSeconds(
                serverProjectSeconds = todaySeconds,
                serverWatermark = summaryWatermark,
                unsyncedEventsForProject = unsynced,
                sessionActive = trackerActive,
                sessionStartedAt = if (trackerActive) tracker.sessionStartedAt else null,
                now = liveEnd,
            ),
        )

        return StatusBarText.build(true, currentLabel, projectSeconds, totalSeconds, pending)
    }

    fun promptSignInIfNeeded(project: Project) {
        if (session != null) return
        if (!signInPromptShown.compareAndSet(false, true)) return
        showSignInNotification(
            project,
            "RunTime needs Sign In to start tracking coding time in Android Studio.",
        )
    }

    fun startSignIn(project: Project?) {
        if (!signInInProgress.compareAndSet(false, true)) return
        ApplicationManager.getApplication().executeOnPooledThread {
            try {
                val host = runCatching { InetAddress.getLocalHost().hostName }.getOrDefault("workstation")
                val label = "Android Studio @ $host"
                val newSession = LoopbackSignIn.run(
                    portalUrl = ProtocolConstants.DEFAULT_PORTAL_URL,
                    label = label,
                    clientVersion = CLIENT_VERSION,
                    openBrowser = { url -> BrowserUtil.browse(url) },
                )
                saveSession(newSession)
                signInPromptShown.set(false)
                flushSafely()
                refreshStatusSafely(forceSummary = true)
                notifyInfo(project, "RunTime is connected to Android Studio. Coding time will sync in the background.")
            } catch (err: Exception) {
                notifyWarning(project, "RunTime sign-in failed: ${err.message ?: err.javaClass.simpleName}")
            } finally {
                signInInProgress.set(false)
            }
        }
    }

    fun signOut(project: Project?) {
        clearSession()
        signInPromptShown.set(false)
        notifyInfo(project, "RunTime is signed out. Coding time will not sync until you sign in again.")
    }

    fun onProjectOpened(project: Project) {
        val path = preferredPathForProject(project) ?: return
        resolveProjectForWindow(project, path)
    }

    fun onUserFileActivity(project: Project, path: String?, language: String?, forceHeartbeat: Boolean = false) {
        if (path.isNullOrBlank()) return
        if (FlutterProjectResolver.isIgnoredGeneratedOrBuildPath(path)) return
        val resolved = resolveProjectForWindow(project, path) ?: return
        tracker.recordActivity(resolved.projectId, language, Instant.now(), forceHeartbeat)
    }

    /** Successful Commit tool-window / Commit action. Arms a short push window for Commit and Push. */
    fun onGitCommitSuccess(project: Project, repoRoot: String) {
        val active = session ?: return
        val tip = readHeadCommit(repoRoot) ?: return
        val resolved = resolveProjectForWindow(project, repoRoot) ?: FlutterProjectResolver().resolve(Path.of(repoRoot))
        val repoKey = resolved.gitRoot?.toString() ?: resolved.repoName ?: repoRoot
        val event = GitMilestones.buildEvent(
            kind = "commit",
            repoKey = repoKey,
            tipOrCommitId = tip,
            projectId = resolved.projectId,
            occurredAtIso = Instant.now().toString(),
        ) ?: return
        queue.enqueue(active.toOwnerKey(), event)
        GitPushIntent.arm(repoRoot)
        if (resolved.projectId == null && !resolved.repoName.isNullOrBlank()) {
            ensureProjectInBackground(project, resolved.repoName!!)
        }
    }

    /** Successful Push that advanced the upstream tip (after an armed push intent). */
    fun onGitPushSuccess(project: Project, repoRoot: String, tip: String) {
        val active = session ?: return
        val resolved = resolveProjectForWindow(project, repoRoot) ?: FlutterProjectResolver().resolve(Path.of(repoRoot))
        val repoKey = resolved.gitRoot?.toString() ?: resolved.repoName ?: repoRoot
        val event = GitMilestones.buildEvent(
            kind = "push",
            repoKey = repoKey,
            tipOrCommitId = tip,
            projectId = resolved.projectId,
            occurredAtIso = Instant.now().toString(),
        ) ?: return
        queue.enqueue(active.toOwnerKey(), event)
    }

    private fun readHeadCommit(repoRoot: String): String? {
        val head = Path.of(repoRoot, ".git", "HEAD")
        if (!java.nio.file.Files.isRegularFile(head)) return null
        val raw = runCatching { java.nio.file.Files.readString(head).trim() }.getOrNull() ?: return null
        if (raw.startsWith("ref:")) {
            val ref = raw.removePrefix("ref:").trim()
            val refFile = Path.of(repoRoot, ".git", ref)
            return runCatching { java.nio.file.Files.readString(refFile).trim() }.getOrNull()
        }
        return raw.takeIf { it.length >= 7 }
    }

    private fun preferredPathForProject(project: Project, fallback: String? = null): String? {
        val selected = runCatching {
            FileEditorManager.getInstance(project).selectedFiles.firstOrNull()?.path
        }.getOrNull()
        return selected?.takeIf { it.isNotBlank() }
            ?: fallback?.takeIf { it.isNotBlank() }
            ?: project.basePath?.takeIf { it.isNotBlank() }
    }

    private fun resolveProjectForWindow(project: Project, path: String): ResolvedFlutterProject? {
        val resolved = projects.resolveLocal(Path.of(path))
        val repoName = resolved.repoName
        if (resolved.projectId == null && !repoName.isNullOrBlank()) {
            ensureProjectInBackground(project, repoName)
        }
        val next = WindowProjectState(
            lastFilePath = path,
            projectId = resolved.projectId,
            label = if (resolved.projectId != null) resolved.label else "Unassigned",
        )
        val prev = windowStates.put(project, next)
        if (prev?.projectId != next.projectId || prev?.label != next.label) {
            LOG.info(
                "RunTime project state changed for '${project.name}': label='${next.label}', " +
                    "projectId=${next.projectId ?: "null"}, repoName=${repoName ?: "null"}, " +
                    "gitRoot=${resolved.gitRoot ?: "null"}",
            )
            updateAllStatusBars()
        }
        return resolved
    }

    private fun reResolveOpenWindows(fallbackPaths: Map<Project, String?> = emptyMap()) {
        for (project in ProjectManager.getInstance().openProjects) {
            if (project.isDisposed) continue
            val path = windowStates[project]?.lastFilePath
                ?: preferredPathForProject(project, fallbackPaths[project])
                ?: continue
            resolveProjectForWindow(project, path)
        }
    }

    private fun refreshCatalogInBackground(active: DeviceSession) {
        val owner = active.toOwnerKey()
        ApplicationManager.getApplication().executeOnPooledThread {
            try {
                projects.refreshCatalog(
                    expectedOwner = owner,
                    fetchProjects = { api.fetchProjects(active) },
                    fetchAliases = { api.fetchProjectAliases(active) },
                )
                reResolveOpenWindows()
                updateAllStatusBars()
            } catch (_: DeviceAuthException) {
                LOG.warn("RunTime catalog refresh rejected (401/403); clearing session.")
                handleRevokedToken()
            } catch (err: Throwable) {
                LOG.warn("RunTime catalog refresh failed (${err.javaClass.simpleName}): ${err.message}")
            }
        }
    }

    private fun ensureProjectInBackground(project: Project, repoName: String) {
        val active = session ?: return
        val owner = active.toOwnerKey()
        ApplicationManager.getApplication().executeOnPooledThread {
            try {
                val ensured = projects.ensureProject(owner, repoName) { name ->
                    api.ensureProject(active, name)
                }
                if (ensured != null) {
                    LOG.info("RunTime resolved repo '$repoName' -> project '${ensured.name}' (${ensured.id}).")
                    val path = windowStates[project]?.lastFilePath ?: preferredPathForProject(project)
                    if (path != null && !project.isDisposed) {
                        resolveProjectForWindow(project, path)
                    } else {
                        reResolveOpenWindows()
                    }
                    updateAllStatusBars()
                }
            } catch (_: DeviceAuthException) {
                LOG.warn("RunTime POST /projects rejected (401/403); clearing session.")
                handleRevokedToken()
            } catch (err: Throwable) {
                LOG.warn("RunTime POST /projects failed for '$repoName' (${err.javaClass.simpleName}): ${err.message}")
            }
        }
    }

    private fun resetOwnerState(newOwner: OwnerKey?) {
        projects.setOwner(newOwner)
        todaySeconds = 0
        todayProjects = emptyList()
        summaryWatermark = null
        projectSummaryWatermarks.clear()
        lastAckedEventAt = null
        lastAckedByProject.clear()
        lastSummaryAt = Instant.EPOCH
        windowStates.clear()
    }

    private fun projectKey(projectId: String?): String = projectId?.lowercase() ?: ""

    private fun sameProject(a: String?, b: String?): Boolean =
        if (a == null) b == null else a.equals(b, ignoreCase = true)

    /** Today's coding seconds for one project (null = unassigned events). */
    private fun sumProjectSeconds(rows: List<TodaySummaryProject>, projectId: String?): Int =
        rows
            .filter { row -> sameProject(row.projectId, projectId) }
            .sumOf { it.codingSeconds }

    private fun loadSavedSession(): DeviceSession? {
        val raw = runCatching { PasswordSafe.instance.getPassword(sessionAttr) }.getOrNull() ?: return null
        return runCatching { gson.fromJson(raw, DeviceSession::class.java) }
            .getOrNull()
            ?.takeIf { it.token.isNotBlank() && it.supabaseUrl.isNotBlank() }
    }

    private fun flushSafely() {
        tracker.checkIdle(Instant.now())
        val active = session ?: return
        val owner = active.toOwnerKey()
        val batch = queue.peek(owner)
        if (batch.isEmpty()) return

        try {
            val result = OwnerScopedQueue.sendBatchWithIsolation(
                batch = batch,
                send = { events -> api.ingest(active, events) },
                isPermanentRejection = { ex -> ex is IngestHttpException && ex.isPermanentRejection },
            )
            if (result.acked.isNotEmpty() || result.rejected.isNotEmpty()) {
                var sawStop = false
                for (ev in batch) {
                    if (ev.id !in result.acked) continue
                    if (ev.type == "context_stop") sawStop = true
                    runCatching { Instant.parse(ev.occurredAt) }.getOrNull()?.let { at ->
                        val prev = lastAckedEventAt
                        if (prev == null || at.isAfter(prev)) lastAckedEventAt = at
                        val k = projectKey(ev.projectId)
                        lastAckedByProject.merge(k, at) { existing, candidate ->
                            if (candidate.isAfter(existing)) candidate else existing
                        }
                    }
                }
                queue.commitResults(owner, result.acked, result.rejected.map { it.id })
                if (sawStop) {
                    refreshStatusSafely(forceSummary = true)
                }
            }
            if (result.error is DeviceAuthException) {
                LOG.warn("RunTime ingest rejected (401/403); clearing session.")
                handleRevokedToken()
            } else if (result.error != null) {
                val err = result.error!!
                LOG.warn("RunTime ingest transient failure (${err.javaClass.simpleName}): ${err.message}")
            }
        } catch (_: DeviceAuthException) {
            LOG.warn("RunTime ingest rejected (401/403); clearing session.")
            handleRevokedToken()
        } catch (err: Throwable) {
            LOG.warn("RunTime ingest failed (${err.javaClass.simpleName}): ${err.message}")
        } finally {
            updateAllStatusBars()
        }
    }

    private fun refreshStatusSafely(forceSummary: Boolean = false) {
        try {
            val active = session
            if (active != null) {
                if (projects.needsCatalogRefresh()) {
                    refreshCatalogInBackground(active)
                }
                if (windowStates.values.any { it.projectId == null }) {
                    reResolveOpenWindows()
                }
                if (forceSummary || Duration.between(lastSummaryAt, Instant.now()).seconds >= 60) {
                    val owner = active.toOwnerKey()
                    val preFetchAcked = lastAckedEventAt
                    val preFetchByProj = HashMap(lastAckedByProject)
                    val summary = api.fetchTodaySummary(active)
                    if (summary != null && owner == session?.toOwnerKey()) {
                        todaySeconds = summary.codingSeconds
                        todayProjects = summary.projects ?: emptyList()
                        summaryWatermark = TodayWatermarkCalculator.resolveEffectiveWatermark(
                            serverLastEventAt = summary.lastEventAt,
                            serverAsOf = summary.asOf,
                            lastAckedBeforeFetch = preFetchAcked,
                            serverCodingSeconds = summary.codingSeconds,
                        )
                        projectSummaryWatermarks.clear()
                        for (row in todayProjects) {
                            val k = projectKey(row.projectId)
                            val wm = TodayWatermarkCalculator.resolveEffectiveWatermark(
                                serverLastEventAt = row.lastEventAt ?: summary.lastEventAt,
                                serverAsOf = summary.asOf,
                                lastAckedBeforeFetch = preFetchByProj[k] ?: preFetchAcked,
                                serverCodingSeconds = row.codingSeconds,
                            )
                            if (wm != null) projectSummaryWatermarks[k] = wm
                        }
                        lastSummaryAt = Instant.now()
                        LOG.info(
                            "RunTime today-summary: codingSeconds=${summary.codingSeconds}, " +
                                "projects=${todayProjects.size}, watermark=${summaryWatermark ?: "null"}",
                        )
                    }
                }
            }
        } catch (_: DeviceAuthException) {
            LOG.warn("RunTime today-summary rejected (401/403); clearing session.")
            handleRevokedToken()
        } catch (err: Throwable) {
            LOG.warn("RunTime today-summary failed (${err.javaClass.simpleName}): ${err.message}")
        } finally {
            updateAllStatusBars()
        }
    }

    private fun handleRevokedToken() {
        // Pause sync, clear active token and project cache, keep owner-scoped queue for same-user re-pair recovery.
        clearSession()
        signInPromptShown.set(false)
        val project = ProjectManager.getInstance().openProjects.firstOrNull()
        showSignInNotification(project, "RunTime session expired or was revoked. Sign in again to reconnect.")
    }

    private fun showSignInNotification(project: Project?, message: String) {
        val group = NotificationGroupManager.getInstance().getNotificationGroup(NOTIFICATION_GROUP_ID) ?: return
        val notification = group.createNotification("RunTime", message, NotificationType.INFORMATION)
        notification.addAction(
            NotificationAction.createSimple("Sign in") {
                notification.expire()
                startSignIn(project)
            },
        )
        notification.notify(project)
    }

    private fun notifyInfo(project: Project?, message: String) {
        NotificationGroupManager.getInstance()
            .getNotificationGroup(NOTIFICATION_GROUP_ID)
            ?.createNotification("RunTime", message, NotificationType.INFORMATION)
            ?.notify(project)
    }

    private fun notifyWarning(project: Project?, message: String) {
        NotificationGroupManager.getInstance()
            .getNotificationGroup(NOTIFICATION_GROUP_ID)
            ?.createNotification("RunTime", message, NotificationType.WARNING)
            ?.notify(project)
    }

    private fun updateAllStatusBars() {
        ApplicationManager.getApplication().invokeLater {
            for (project in ProjectManager.getInstance().openProjects) {
                if (project.isDisposed) continue
                WindowManager.getInstance().getStatusBar(project)?.updateWidget(WIDGET_ID)
            }
        }
    }

    override fun dispose() {
        scheduler.shutdownNow()
        tracker.stopAtLastActivity()
    }

    companion object {
        private val LOG = Logger.getInstance(RunTimeAppService::class.java)
        const val PLUGIN_ID = "app.myruntime.androidstudio"
        const val CLIENT_VERSION = "0.1.4"
        const val WIDGET_ID = "RunTimeStatusBarWidget"
        const val NOTIFICATION_GROUP_ID = "RunTime Notifications"

        fun getInstance(): RunTimeAppService =
            ApplicationManager.getApplication().getService(RunTimeAppService::class.java)
    }
}

class RunTimeStartupActivity : ProjectActivity {
    private fun fileBelongsToProject(project: Project, vFile: com.intellij.openapi.vfs.VirtualFile): Boolean {
        val guessed = runCatching { ProjectLocator.getInstance().guessProjectForFile(vFile) }.getOrNull()
        if (guessed != null) return guessed == project
        val base = project.basePath?.replace('\\', '/')?.trimEnd('/') ?: return true
        val filePath = vFile.path.replace('\\', '/')
        if (filePath.equals(base, ignoreCase = true) || filePath.startsWith("$base/", ignoreCase = true)) {
            return true
        }
        return ProjectManager.getInstance().openProjects.size <= 1
    }

    override suspend fun execute(project: Project) {
        val service = RunTimeAppService.getInstance()
        service.promptSignInIfNeeded(project)
        service.onProjectOpened(project)

        runCatching {
            GitRepoChangeBridge(project) { root, tip ->
                service.onGitPushSuccess(project, root, tip)
            }.start()
        }

        runCatching {
            val actionBus = ApplicationManager.getApplication().messageBus.connect(project)
            actionBus.subscribe(
                com.intellij.openapi.actionSystem.ex.AnActionListener.TOPIC,
                object : com.intellij.openapi.actionSystem.ex.AnActionListener {
                    override fun beforeActionPerformed(
                        action: AnAction,
                        event: AnActionEvent,
                    ) {
                        val id = com.intellij.openapi.actionSystem.ActionManager.getInstance().getId(action) ?: return
                        val isPush =
                            id == "Vcs.Push" ||
                                id == "Git.Push" ||
                                (id.contains("Push", ignoreCase = true) && id.contains("Git", ignoreCase = true))
                        if (isPush) {
                            GitPushIntent.armAll(project)
                        }
                    }
                },
            )
        }

        // Document edits: only count user-initiated commands (excludes Gradle sync, codegen, indexing).
        EditorFactory.getInstance().eventMulticaster.addDocumentListener(
            object : DocumentListener {
                override fun documentChanged(event: DocumentEvent) {
                    if (CommandProcessor.getInstance().currentCommand == null) return
                    val vFile = FileDocumentManager.getInstance().getFile(event.document) ?: return
                    if (!fileBelongsToProject(project, vFile)) return
                    service.onUserFileActivity(project, vFile.path, vFile.extension)
                }
            },
            project,
        )

        val bus = project.messageBus.connect(project)
        bus.subscribe(
            FileDocumentManagerListener.TOPIC,
            object : FileDocumentManagerListener {
                override fun beforeDocumentSaving(document: Document) {
                    val vFile = FileDocumentManager.getInstance().getFile(document) ?: return
                    if (!fileBelongsToProject(project, vFile)) return
                    service.onUserFileActivity(project, vFile.path, vFile.extension)
                }
            },
        )

        bus.subscribe(
            FileEditorManagerListener.FILE_EDITOR_MANAGER,
            object : FileEditorManagerListener {
                override fun selectionChanged(event: FileEditorManagerEvent) {
                    val vFile = event.newFile ?: return
                    service.onUserFileActivity(project, vFile.path, vFile.extension)
                }
            },
        )

        // Explicit Run/Debug start & stop transitions only; passively running emulators do not extend time.
        bus.subscribe(
            ExecutionManager.EXECUTION_TOPIC,
            object : ExecutionListener {
                override fun processStarted(executorId: String, env: ExecutionEnvironment, handler: ProcessHandler) {
                    service.onUserFileActivity(project, project.basePath, "debugging", forceHeartbeat = true)
                }

                override fun processTerminated(executorId: String, env: ExecutionEnvironment, handler: ProcessHandler, exitCode: Int) {
                    service.onUserFileActivity(project, project.basePath, "debugging", forceHeartbeat = true)
                }
            },
        )
    }
}

class RunTimeSignInAction : AnAction("Sign In...") {
    override fun actionPerformed(e: AnActionEvent) {
        RunTimeAppService.getInstance().startSignIn(e.project)
    }
}

class RunTimeSignOutAction : AnAction("Sign Out") {
    override fun actionPerformed(e: AnActionEvent) {
        RunTimeAppService.getInstance().signOut(e.project)
    }
}

class RunTimeStatusBarWidgetFactory : StatusBarWidgetFactory {
    override fun getId(): String = RunTimeAppService.WIDGET_ID
    override fun getDisplayName(): String = "RunTime"
    override fun createWidget(project: Project): StatusBarWidget = object : StatusBarWidget, StatusBarWidget.TextPresentation {
        override fun ID(): String = RunTimeAppService.WIDGET_ID
        override fun getPresentation(): StatusBarWidget.WidgetPresentation = this
        override fun install(statusBar: StatusBar) {}
        override fun dispose() {}
        override fun getText(): String = RunTimeAppService.getInstance().statusText(project)
        override fun getAlignment(): Float = 0.5f
        override fun getTooltipText(): String =
            if (RunTimeAppService.getInstance().isSignedIn()) {
                "RunTime coding tracker — click Tools > RunTime for options"
            } else {
                "Click to Sign In to RunTime"
            }

        override fun getClickConsumer(): Consumer<MouseEvent> = Consumer {
            val svc = RunTimeAppService.getInstance()
            if (!svc.isSignedIn()) {
                svc.startSignIn(project)
            }
        }
    }
}
