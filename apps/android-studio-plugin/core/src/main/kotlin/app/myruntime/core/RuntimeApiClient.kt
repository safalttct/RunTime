package app.myruntime.core

import com.google.gson.Gson
import java.net.URI
import java.net.http.HttpClient
import java.net.http.HttpRequest
import java.net.http.HttpResponse
import java.time.Duration

class DeviceAuthException(val statusCode: Int, message: String) : RuntimeException(message)

class IngestHttpException(val statusCode: Int, message: String) : RuntimeException(message) {
    val isPermanentRejection: Boolean
        get() = statusCode in 400..499 &&
            statusCode != 401 &&
            statusCode != 403 &&
            statusCode != 408 &&
            statusCode != 429
}

data class TodaySummaryProject(
    val projectId: String? = null,
    val codingSeconds: Int = 0,
)

data class TodaySummaryResponse(
    val date: String = "",
    val ownerUserId: String? = null,
    val teamId: String? = null,
    val asOf: String? = null,
    val codingSeconds: Int = 0,
    val projects: List<TodaySummaryProject>? = null,
)

/** A team project as returned by the portal (id + display name). */
data class ProjectRef(val id: String, val name: String)

private data class EnsureProjectBody(val name: String)
private data class EnsureProjectResponse(val project: ProjectRef? = null)

private data class IngestRequestBody(val events: List<ActivityEvent>)
private data class IngestResponseBody(val ackedIds: List<String>? = null)

class RuntimeApiClient(
    private val http: HttpClient = HttpClient.newBuilder()
        .connectTimeout(Duration.ofSeconds(15))
        .build(),
) {
    private val gson = Gson()

    fun ingest(session: DeviceSession, events: List<ActivityEvent>): List<String> {
        if (!TrustRules.isTrustedSupabaseUrl(session.supabaseUrl)) {
            throw IllegalStateException("Untrusted Supabase URL.")
        }
        val base = session.supabaseUrl.trim().trimEnd('/')
        val req = HttpRequest.newBuilder()
            .uri(URI.create("$base/functions/v1/ingest"))
            .timeout(Duration.ofSeconds(15))
            .header("Content-Type", "application/json")
            .header("Authorization", "Bearer ${session.token}")
            .POST(HttpRequest.BodyPublishers.ofString(gson.toJson(IngestRequestBody(events))))
            .build()

        val res = http.send(req, HttpResponse.BodyHandlers.ofString())
        val code = res.statusCode()
        if (code == 401 || code == 403) {
            throw DeviceAuthException(code, res.body())
        }
        if (code !in 200..299) {
            throw IngestHttpException(code, res.body())
        }
        val parsed = runCatching { gson.fromJson(res.body(), IngestResponseBody::class.java) }.getOrNull()
        return parsed?.ackedIds ?: emptyList()
    }

    /**
     * Finds or creates the team project for a git repository name (same endpoint the VS Code
     * and Visual Studio extensions use). Returns null when the server did not return a usable project.
     */
    fun ensureProject(session: DeviceSession, repoName: String): ProjectRef? {
        if (!TrustRules.isTrustedSupabaseUrl(session.supabaseUrl)) return null
        val name = repoName.trim()
        if (name.isEmpty() || name.length > 120) return null
        val base = session.supabaseUrl.trim().trimEnd('/')
        val req = HttpRequest.newBuilder()
            .uri(URI.create("$base/functions/v1/projects"))
            .timeout(Duration.ofSeconds(15))
            .header("Content-Type", "application/json")
            .header("Authorization", "Bearer ${session.token}")
            .POST(HttpRequest.BodyPublishers.ofString(gson.toJson(EnsureProjectBody(name))))
            .build()

        val res = http.send(req, HttpResponse.BodyHandlers.ofString())
        val code = res.statusCode()
        if (code == 401 || code == 403) {
            throw DeviceAuthException(code, "Device token rejected.")
        }
        if (code !in 200..299) return null
        val parsed = runCatching { gson.fromJson(res.body(), EnsureProjectResponse::class.java) }.getOrNull()
        val project = parsed?.project ?: return null
        if (project.id.isBlank() || project.name.isBlank()) return null
        return project
    }

    fun fetchTodaySummary(session: DeviceSession): TodaySummaryResponse? {
        if (!TrustRules.isTrustedSupabaseUrl(session.supabaseUrl)) return null
        val base = session.supabaseUrl.trim().trimEnd('/')
        val req = HttpRequest.newBuilder()
            .uri(URI.create("$base/functions/v1/today-summary"))
            .timeout(Duration.ofSeconds(15))
            .header("Authorization", "Bearer ${session.token}")
            .GET()
            .build()

        val res = http.send(req, HttpResponse.BodyHandlers.ofString())
        val code = res.statusCode()
        if (code == 401 || code == 403) {
            throw DeviceAuthException(code, "Device token rejected.")
        }
        if (code !in 200..299) return null
        return runCatching { gson.fromJson(res.body(), TodaySummaryResponse::class.java) }.getOrNull()
    }
}
