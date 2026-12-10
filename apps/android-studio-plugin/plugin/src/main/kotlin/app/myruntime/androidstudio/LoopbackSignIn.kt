package app.myruntime.androidstudio

import app.myruntime.core.DeviceSession
import app.myruntime.core.LoopbackSignInProtocol
import app.myruntime.core.TrustRules
import com.sun.net.httpserver.HttpExchange
import com.sun.net.httpserver.HttpServer
import java.net.InetAddress
import java.net.InetSocketAddress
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
    const val CALLBACK_PATH = LoopbackSignInProtocol.CALLBACK_PATH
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
            val connectUrl = LoopbackSignInProtocol.buildConnectUrl(portalUrl, label, callback, state, clientVersion)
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
        val params = LoopbackSignInProtocol.parseQuery(exchange.requestURI.rawQuery ?: "")
        val (session, error) = LoopbackSignInProtocol.validateCallback(exchange.requestURI.path, params, expectedState)
        writeResponse(exchange, session != null, error)
        if (session != null) {
            future.complete(session)
        }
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
