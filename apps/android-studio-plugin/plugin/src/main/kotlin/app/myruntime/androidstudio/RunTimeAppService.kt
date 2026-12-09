package app.myruntime.androidstudio

import app.myruntime.core.ActivityTracker
import app.myruntime.core.DeviceAuthException
import app.myruntime.core.DeviceSession
import app.myruntime.core.FlutterProjectResolver
import app.myruntime.core.IngestHttpException
import app.myruntime.core.InstallMarkerStore
import app.myruntime.core.OwnerScopedQueue
import app.myruntime.core.ProtocolConstants
import app.myruntime.core.RuntimeApiClient
import app.myruntime.core.StatusBarText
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
import com.intellij.notification.Notification
import com.intellij.notification.NotificationAction
import com.intellij.notification.NotificationGroupManager
import com.intellij.notification.NotificationType
import com.intellij.openapi.Disposable
import com.intellij.openapi.actionSystem.AnAction
import com.intellij.openapi.actionSystem.AnActionEvent
import com.intellij.openapi.application.ApplicationManager
import com.intellij.openapi.application.PathManager
import com.intellij.openapi.command.CommandProcessor
import com.intellij.openapi.components.Service
import com.intellij.openapi.editor.EditorFactory
import com.intellij.openapi.editor.event.DocumentEvent
import com.intellij.openapi.editor.event.DocumentListener
import com.intellij.openapi.extensions.PluginId
import com.intellij.openapi.fileEditor.FileDocumentManager
import com.intellij.openapi.fileEditor.FileEditorManagerEvent
import com.intellij.openapi.fileEditor.FileEditorManagerListener
import com.intellij.openapi.project.DumbService
import com.intellij.openapi.project.Project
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
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

@Service(Service.Level.APP)
class RunTimeAppService : Disposable {
    private val runtimeDir = Path.of(PathManager.getSystemPath(), "runtime")
    private val queue = OwnerScopedQueue(runtimeDir.resolve("queues"))
    private val installMarker = InstallMarkerStore(runtimeDir)
    private val resolver = FlutterProjectResolver()
    private val api = RuntimeApiClient()
    private val gson = Gson()
    private val sessionAttr = CredentialAttributes(generateServiceName("RunTime", "DeviceSession"))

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
        scheduler.scheduleWithFixedDelay({ refreshStatusSafely() }, 2, 30, TimeUnit.SECONDS)
    }

    fun isSignedIn(): Boolean = session != null

    fun saveSession(deviceSession: DeviceSession) {
        session = deviceSession
        lastSummaryAt = Instant.EPOCH
        PasswordSafe.instance.set(sessionAttr, Credentials(deviceSession.deviceId, gson.toJson(deviceSession)))
        updateAllStatusBars()
    }

    fun clearSession() {
        session = null
        todaySeconds = 0
        lastSummaryAt = Instant.EPOCH
        PasswordSafe.instance.set(sessionAttr, null)
        updateAllStatusBars()
    }

    fun statusText(): String {
        val active = session
        val pending = if (active != null) queue.depth(active.toOwnerKey()) else 0
        return StatusBarText.build(active != null, todaySeconds, pending)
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
                refreshStatusSafely()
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

    fun onUserFileActivity(project: Project, path: String?, language: String?, forceHeartbeat: Boolean = false) {
        if (path.isNullOrBlank()) return
        if (DumbService.isDumb(project)) return
        if (FlutterProjectResolver.isIgnoredGeneratedOrBuildPath(path)) return
        val resolved = resolver.resolve(Path.of(path))
        tracker.recordActivity(resolved.projectId, language, Instant.now(), forceHeartbeat)
    }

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
                queue.commitResults(owner, result.acked, result.rejected.map { it.id })
            }
            if (result.error is DeviceAuthException) {
                handleRevokedToken()
            }
        } catch (_: DeviceAuthException) {
            handleRevokedToken()
        } catch (_: Throwable) {
            // Transient network error; next tick retries with persisted queue intact.
        } finally {
            updateAllStatusBars()
        }
    }

    private fun refreshStatusSafely() {
        try {
            val active = session
            if (active != null && Duration.between(lastSummaryAt, Instant.now()).seconds >= 60) {
                val summary = api.fetchTodaySummary(active)
                if (summary != null) {
                    todaySeconds = summary.codingSeconds
                    lastSummaryAt = Instant.now()
                }
            }
        } catch (_: DeviceAuthException) {
            handleRevokedToken()
        } catch (_: Throwable) {
            // Keep last known total while offline.
        } finally {
            updateAllStatusBars()
        }
    }

    private fun handleRevokedToken() {
        // Pause sync, clear active token, keep owner-scoped queue for same-user re-pair recovery.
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
        tracker.stopContext(Instant.now())
    }

    companion object {
        const val PLUGIN_ID = "app.myruntime.androidstudio"
        const val CLIENT_VERSION = "0.1.1"
        const val WIDGET_ID = "RunTimeStatusBarWidget"
        const val NOTIFICATION_GROUP_ID = "RunTime Notifications"

        fun getInstance(): RunTimeAppService =
            ApplicationManager.getApplication().getService(RunTimeAppService::class.java)
    }
}

class RunTimeStartupActivity : ProjectActivity {
    override suspend fun execute(project: Project) {
        val service = RunTimeAppService.getInstance()
        service.promptSignInIfNeeded(project)

        // Document edits: only count user-initiated commands (excludes Gradle sync, codegen, indexing).
        EditorFactory.getInstance().eventMulticaster.addDocumentListener(
            object : DocumentListener {
                override fun documentChanged(event: DocumentEvent) {
                    if (CommandProcessor.getInstance().currentCommand == null) return
                    val vFile = FileDocumentManager.getInstance().getFile(event.document) ?: return
                    service.onUserFileActivity(project, vFile.path, vFile.extension)
                }
            },
            project,
        )

        val bus = project.messageBus.connect(project)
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
        override fun getText(): String = RunTimeAppService.getInstance().statusText()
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
