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

    fun recordActivity(
        projectId: String?,
        language: String?,
        now: Instant,
        forceHeartbeat: Boolean = false,
    ) {
        val projectChanged = projectId != currentProjectId
        currentProjectId = projectId
        if (!language.isNullOrBlank()) currentLanguage = language

        if (contextActive && Duration.between(lastActivity, now) >= idleTimeout) {
            stopContext(lastActivity)
        }

        lastActivity = now

        if (!contextActive) {
            startContext(now)
            return
        }

        val due = Duration.between(lastHeartbeat, now) >= heartbeatInterval
        if (forceHeartbeat || projectChanged || due) {
            emit("heartbeat", now)
            lastHeartbeat = now
        }
    }

    fun checkIdle(now: Instant) {
        if (contextActive && Duration.between(lastActivity, now) >= idleTimeout) {
            stopContext(now)
        }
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
            )
        )
    }
}
