package app.myruntime.androidstudio

import app.myruntime.core.ActivityTracker
import app.myruntime.core.DeviceSession
import app.myruntime.core.FlutterProjectResolver
import app.myruntime.core.OwnerScopedQueue
import app.myruntime.core.ProtocolConstants
import com.intellij.credentialStore.CredentialAttributes
import com.intellij.credentialStore.Credentials
import com.intellij.credentialStore.generateServiceName
import com.intellij.execution.ExecutionListener
import com.intellij.execution.ExecutionManager
import com.intellij.execution.process.ProcessHandler
import com.intellij.execution.runners.ExecutionEnvironment
import com.intellij.ide.passwordSafe.PasswordSafe
import com.intellij.openapi.Disposable
import com.intellij.openapi.application.ApplicationManager
import com.intellij.openapi.application.PathManager
import com.intellij.openapi.command.CommandProcessor
import com.intellij.openapi.components.Service
import com.intellij.openapi.editor.EditorFactory
import com.intellij.openapi.editor.event.DocumentEvent
import com.intellij.openapi.editor.event.DocumentListener
import com.intellij.openapi.fileEditor.FileDocumentManager
import com.intellij.openapi.fileEditor.FileEditorManagerEvent
import com.intellij.openapi.fileEditor.FileEditorManagerListener
import com.intellij.openapi.project.DumbService
import com.intellij.openapi.project.Project
import com.intellij.openapi.startup.ProjectActivity
import com.intellij.openapi.wm.StatusBar
import com.intellij.openapi.wm.StatusBarWidget
import com.intellij.openapi.wm.StatusBarWidgetFactory
import com.intellij.util.Consumer
import java.awt.event.MouseEvent
import java.nio.file.Path
import java.time.Instant

@Service(Service.Level.APP)
class RunTimeAppService : Disposable {
    private val queue = OwnerScopedQueue(Path.of(PathManager.getSystemPath(), "runtime", "queues"))
    private val resolver = FlutterProjectResolver()
    private val tokenAttr = CredentialAttributes(generateServiceName("RunTime", "DeviceToken"))

    @Volatile
    private var session: DeviceSession? = null

    private val tracker = ActivityTracker(
        onEvent = { ev ->
            session?.let { active -> queue.enqueue(active.toOwnerKey(), ev) }
        },
        idleMinutes = ProtocolConstants.DEFAULT_IDLE_MINUTES,
    )

    fun saveToken(deviceSession: DeviceSession) {
        session = deviceSession
        PasswordSafe.instance.set(tokenAttr, Credentials(deviceSession.deviceId, deviceSession.token))
    }

    fun clearSession() {
        session = null
        PasswordSafe.instance.set(tokenAttr, null)
    }

    fun statusText(): String =
        if (session == null) "RunTime: Pair" else if (tracker.isActive()) "RunTime: Active" else "RunTime: Ready"

    fun onUserFileActivity(project: Project, path: String?, language: String?, forceHeartbeat: Boolean = false) {
        if (DumbService.isDumb(project)) return
        if (FlutterProjectResolver.isIgnoredGeneratedOrBuildPath(path)) return
        val resolved = resolver.resolve(Path.of(path!!))
        tracker.recordActivity(resolved.projectId, language, Instant.now(), forceHeartbeat)
    }

    override fun dispose() {
        tracker.stopContext(Instant.now())
    }

    companion object {
        fun getInstance(): RunTimeAppService =
            ApplicationManager.getApplication().getService(RunTimeAppService::class.java)
    }
}

class RunTimeStartupActivity : ProjectActivity {
    override suspend fun execute(project: Project) {
        val service = RunTimeAppService.getInstance()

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

class RunTimeStatusBarWidgetFactory : StatusBarWidgetFactory {
    override fun getId(): String = "RunTimeStatusBarWidget"
    override fun getDisplayName(): String = "RunTime"
    override fun createWidget(project: Project): StatusBarWidget = object : StatusBarWidget, StatusBarWidget.TextPresentation {
        override fun ID(): String = "RunTimeStatusBarWidget"
        override fun getPresentation(): StatusBarWidget.WidgetPresentation = this
        override fun install(statusBar: StatusBar) {}
        override fun dispose() {}
        override fun getText(): String = RunTimeAppService.getInstance().statusText()
        override fun getAlignment(): Float = 0.5f
        override fun getTooltipText(): String = "RunTime coding tracker"
        override fun getClickConsumer(): Consumer<MouseEvent>? = null
    }
}
