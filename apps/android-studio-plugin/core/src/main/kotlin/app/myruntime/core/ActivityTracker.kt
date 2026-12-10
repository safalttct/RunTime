package app.myruntime.core

import java.time.Duration
import java.time.Instant
import java.util.UUID

class ActivityTracker(
    private val onEvent: (ActivityEvent) -> Unit,
    idleMinutes: Int = ProtocolConstants.DEFAULT_IDLE_MINUTES,
) {
    private val windowInstanceId = UUID.randomUUID().toString()
    private val idleTimeout = Duration.ofMinutes(idleMinutes.coerceIn(1, 120).toLong())
    private val heartbeatInterval = Duration.ofSeconds(ProtocolConstants.HEARTBEAT_INTERVAL_SECONDS.toLong())

    private var contextActive = false
    private var sessionId: String? = null
    private var lastActivity: Instant = Instant.EPOCH
    private var lastHeartbeat: Instant = Instant.EPOCH
    private var currentProjectId: String? = null
    private var currentLanguage: String? = null

    var sessionStartedAt: Instant? = null
        private set

    fun isActive(): Boolean = contextActive
    fun currentProjectId(): String? = currentProjectId
    fun lastActivityAt(): Instant? = if (contextActive) lastActivity else null

    fun recordActivity(
        projectId: String?,
        language: String?,
        now: Instant,
        forceHeartbeat: Boolean = false,
    ) {
        // Check idle BEFORE mutating current project so any idle stop closes the previous project at its last real activity.
        if (contextActive && Duration.between(lastActivity, now) >= idleTimeout) {
            stopContext(lastActivity)
        }

        val projectChanged = !sameProject(projectId, currentProjectId)

        // When switching projects while active, close the previous project cleanly at its last real activity
        // and open a fresh session for the new project so Project A stops accruing immediately.
        if (contextActive && projectChanged) {
            stopContext(lastActivity)
        }

        currentProjectId = projectId
        if (!language.isNullOrBlank()) currentLanguage = language

        lastActivity = now

        if (!contextActive) {
            startContext(now)
            return
        }

        val due = Duration.between(lastHeartbeat, now) >= heartbeatInterval
        if (forceHeartbeat || due) {
            emit("heartbeat", now)
            lastHeartbeat = now
        }
    }

    /**
     * Checks whether the user has been idle for at least the configured timeout.
     * Stops the session at [lastActivity] (never [now]) so unattended idle/sleep gaps add zero coding seconds.
     */
    fun checkIdle(now: Instant) {
        if (contextActive && Duration.between(lastActivity, now) >= idleTimeout) {
            stopContext(lastActivity)
        }
    }

    /** Stops an active session at its last recorded real activity (for shutdown/close). */
    fun stopAtLastActivity() {
        if (!contextActive) return
        stopContext(lastActivity)
    }

    fun stopContext(now: Instant) {
        if (!contextActive) return
        emit("context_stop", now)
        contextActive = false
        sessionId = null
        sessionStartedAt = null
    }

    private fun startContext(now: Instant) {
        contextActive = true
        sessionStartedAt = now
        sessionId = "${ProtocolConstants.CLIENT_APP_ANDROID_STUDIO}:$windowInstanceId:${UUID.randomUUID()}"
        emit("context_start", now)
        emit("heartbeat", now)
        lastHeartbeat = now
    }

    private fun emit(type: String, now: Instant) {
        onEvent(
            ActivityEvent(
                id = UUID.randomUUID().toString(),
                occurredAt = now.toString(),
                source = "editor",
                type = type,
                projectId = currentProjectId,
                language = currentLanguage,
                sessionId = sessionId,
            ),
        )
    }

    private fun sameProject(a: String?, b: String?): Boolean =
        if (a == null) b == null else a.equals(b, ignoreCase = true)
}
