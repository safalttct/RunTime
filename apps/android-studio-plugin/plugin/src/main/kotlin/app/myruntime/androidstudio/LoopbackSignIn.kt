package app.myruntime.androidstudio

import app.myruntime.core.DeviceSession
import app.myruntime.core.ProtocolConstants
import app.myruntime.core.TrustRules
import com.sun.net.httpserver.HttpExchange
import com.sun.net.httpserver.HttpServer
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.URLDecoder
import java.net.URLEncoder
import java.nio.charset.StandardCharsets
import java.security.SecureRandom
import java.util.Base64
import java.util.concurrent.CompletableFuture
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException

/**
 * Browser sign-in for Android Studio. Starts a one-shot listener on 127.0.0.1 with an ephemeral port,
 * opens the portal's /extension/connect page with a single-use state, and accepts only the callback
 * that echoes that state.
 */
object LoopbackSignIn {
    const val CALLBACK_PATH = "/runtime-signin/"
    private const val TIMEOUT_MINUTES = 5L

    fun run(
        portalUrl: String,
        label: String,
        clientVersion: String,
        openBrowser: (String) -> Unit,
    ): DeviceSession {
        require(TrustRules.isTrustedPortalUrl(portalUrl)) { "Untrusted RunTime portal URL." }

        val state = createState()
        val future = CompletableFuture<DeviceSession>()
        val server = HttpServer.create(InetSocketAddress(InetAddress.getLoopbackAddress(), 0), 0)
        val port = server.address.port
        val callback = "http://127.0.0.1:$port$CALLBACK_PATH"

        server.createContext(CALLBACK_PATH) { exchange ->
            handleCallback(exchange, state, future)
        }
        server.start()

        return try {
            val connectUrl = buildConnectUrl(portalUrl, label, callback, state, clientVersion)
            openBrowser(connectUrl)
            try {
                future.get(TIMEOUT_MINUTES, TimeUnit.MINUTES)
            } catch (_: TimeoutException) {
                throw IllegalStateException("Sign-in timed out. Start Sign In again from Tools > RunTime.")
            }
        } finally {
            server.stop(0)
        }
    }

    private fun handleCallback(
        exchange: HttpExchange,
        expectedState: String,
        future: CompletableFuture<DeviceSession>,
    ) {
        val params = parseQuery(exchange.requestURI.rawQuery ?: "")
        val (session, error) = validateCallback(params, expectedState)
        writeResponse(exchange, session != null, error)
        if (session != null) {
            future.complete(session)
        }
    }

    private fun validateCallback(
        params: Map<String, String>,
        expectedState: String,
    ): Pair<DeviceSession?, String?> {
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

    private fun writeResponse(exchange: HttpExchange, ok: Boolean, error: String?) {
        val html = if (ok) {
            "<!doctype html><html><head><meta charset=\"utf-8\"><title>RunTime</title></head>" +
                "<body style=\"font-family:sans-serif;padding:32px\">" +
                "<h2>RunTime is connected to Android Studio</h2>" +
                "<p>You can close this tab and return to Android Studio.</p></body></html>"
        } else {
            "<!doctype html><html><head><meta charset=\"utf-8\"><title>RunTime</title></head>" +
                "<body style=\"font-family:sans-serif;padding:32px\">" +
                "<h2>RunTime could not connect</h2><p>${htmlEncode(error ?: "Unknown error.")}</p></body></html>"
        }
        val bytes = html.toByteArray(StandardCharsets.UTF_8)
        exchange.responseHeaders.add("Content-Type", "text/html; charset=utf-8")
        exchange.responseHeaders.add("Cache-Control", "no-store")
        exchange.sendResponseHeaders(if (ok) 200 else 400, bytes.size.toLong())
        exchange.responseBody.use { it.write(bytes) }
    }

    private fun buildConnectUrl(
        portalUrl: String,
        label: String,
        callback: String,
        state: String,
        clientVersion: String,
    ): String {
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

    private fun parseQuery(raw: String): Map<String, String> {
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

    private fun htmlEncode(text: String): String =
        text.replace("&", "&amp;")
            .replace("<", "&lt;")
            .replace(">", "&gt;")
            .replace("\"", "&quot;")

    private fun createState(): String {
        val bytes = ByteArray(32)
        SecureRandom().nextBytes(bytes)
        return Base64.getUrlEncoder().withoutPadding().encodeToString(bytes)
    }
}
