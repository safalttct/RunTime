package app.myruntime.core

import java.net.URLDecoder
import java.net.URLEncoder
import java.nio.charset.StandardCharsets

/**
 * Shared URL builder and callback validator for browser-based loopback sign-in.
 * Kept in core so unit tests exercise the exact validation rules used by the plugin.
 */
object LoopbackSignInProtocol {
    const val CALLBACK_PATH = "/runtime-signin/"

    fun buildConnectUrl(
        portalUrl: String,
        label: String,
        callback: String,
        state: String,
        clientVersion: String,
    ): String {
        require(TrustRules.isTrustedPortalUrl(portalUrl)) { "Untrusted RunTime portal URL." }
        val enc = { s: String -> URLEncoder.encode(s, StandardCharsets.UTF_8) }
        val q = listOf(
            "source" to "editor",
            "label" to label,
            "callback" to callback,
            "state" to state,
            "clientApp" to ProtocolConstants.CLIENT_APP_ANDROID_STUDIO,
            "clientVersion" to clientVersion,
        ).joinToString("&") { (k, v) -> "${enc(k)}=${enc(v)}" }
        return "${portalUrl.trim().trimEnd('/')}/extension/connect?$q"
    }

    fun parseQuery(raw: String): Map<String, String> {
        if (raw.isEmpty()) return emptyMap()
        val out = linkedMapOf<String, String>()
        for (part in raw.split('&')) {
            val idx = part.indexOf('=')
            if (idx <= 0) continue
            val k = URLDecoder.decode(part.substring(0, idx), StandardCharsets.UTF_8)
            val v = URLDecoder.decode(part.substring(idx + 1), StandardCharsets.UTF_8)
            out[k] = v
        }
        return out
    }

    fun validateCallback(
        path: String?,
        params: Map<String, String>,
        expectedState: String,
    ): Pair<DeviceSession?, String?> {
        if (path != CALLBACK_PATH) {
            return null to "Not found."
        }
        if (params["state"] != expectedState) {
            return null to "This sign-in was not started from Android Studio, or it has already been used."
        }
        val token = params["token"].orEmpty().trim()
        val supabaseUrl = params["supabaseUrl"].orEmpty().trim().trimEnd('/')
        val teamId = params["teamId"].orEmpty().trim()
        val ownerUserId = params["ownerUserId"].orEmpty().trim()
        val deviceId = params["deviceId"].orEmpty().trim()

        if (token.isEmpty()) return null to "Sign-in response was missing the device token."
        if (!TrustRules.isTrustedSupabaseUrl(supabaseUrl)) {
            return null to "Sign-in response pointed to an untrusted Supabase host. Sign-in was refused."
        }
        if (teamId.isEmpty() || ownerUserId.isEmpty()) {
            return null to "Sign-in response was missing team or user details."
        }

        return DeviceSession(
            deviceId = deviceId,
            token = token,
            teamId = teamId,
            ownerUserId = ownerUserId,
            supabaseUrl = supabaseUrl,
        ) to null
    }
}
