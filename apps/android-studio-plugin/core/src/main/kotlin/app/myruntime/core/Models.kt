package app.myruntime.core

import java.net.URI
import java.security.MessageDigest

object ProtocolConstants {
    const val INGEST_BATCH_MAX = 100
    const val DEFAULT_BATCH_SIZE = 40
    const val TOMBSTONE_LIMIT = 5000
    const val DEFAULT_IDLE_MINUTES = 15
    const val CODING_GAP_SECONDS = 15 * 60
    const val HEARTBEAT_INTERVAL_SECONDS = 2 * 60
    const val CLIENT_APP_ANDROID_STUDIO = "android_studio"
    const val DEFAULT_PORTAL_URL = "https://myruntime.vercel.app"
}

data class ActivityEvent(
    val id: String,
    val occurredAt: String,
    val source: String = "editor",
    val type: String = "heartbeat",
    val projectId: String? = null,
    val language: String? = null,
    val sessionId: String? = null,
)

data class OwnerKey(
    val supabaseUrl: String,
    val teamId: String,
    val ownerUserId: String,
) {
    private val normalized = "${supabaseUrl.trim().trimEnd('/').lowercase()}|${teamId.trim().lowercase()}|${ownerUserId.trim().lowercase()}"

    fun storageHash(): String {
        val digest = MessageDigest.getInstance("SHA-256").digest(normalized.toByteArray(Charsets.UTF_8))
        return digest.joinToString("") { "%02x".format(it) }
    }
}

data class DeviceSession(
    val deviceId: String,
    val token: String,
    val teamId: String,
    val ownerUserId: String,
    val supabaseUrl: String,
) {
    fun toOwnerKey() = OwnerKey(supabaseUrl, teamId, ownerUserId)
}

object TrustRules {
    fun isTrustedSupabaseUrl(raw: String?): Boolean {
        if (raw.isNullOrBlank()) return false
        val uri = runCatching { URI(raw.trim()) }.getOrNull() ?: return false
        if (!uri.userInfo.isNullOrEmpty()) return false
        val host = uri.host?.lowercase() ?: return false
        return when (uri.scheme?.lowercase()) {
            "https" -> host.endsWith(".supabase.co")
            "http" -> host == "localhost" || host == "127.0.0.1"
            else -> false
        }
    }

    fun isTrustedPortalUrl(raw: String?): Boolean {
        if (raw.isNullOrBlank()) return false
        val uri = runCatching { URI(raw.trim()) }.getOrNull() ?: return false
        if (!uri.userInfo.isNullOrEmpty()) return false
        val host = uri.host?.lowercase() ?: return false
        return when (uri.scheme?.lowercase()) {
            "https" -> host == "myruntime.vercel.app"
            "http" -> host == "localhost" || host == "127.0.0.1"
            else -> false
        }
    }
}
