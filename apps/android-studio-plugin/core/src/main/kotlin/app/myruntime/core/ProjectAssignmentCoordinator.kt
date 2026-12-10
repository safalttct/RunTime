package app.myruntime.core

import java.nio.file.Path
import java.time.Duration
import java.time.Instant
import java.util.concurrent.CompletableFuture

/**
 * Coordinates owner-scoped project catalog caching, single-flight POST /projects resolution,
 * retry backoff on failure/offline, and account-switch invalidation.
 */
class ProjectAssignmentCoordinator(
    private val clock: () -> Instant = { Instant.now() },
    private val retryDelay: Duration = Duration.ofSeconds(60),
    private val catalogTtl: Duration = Duration.ofMinutes(15),
) {
    private val gate = Any()
    private var owner: OwnerKey? = null
    private var generation: Long = 0
    private var catalogFetchedAt: Instant = Instant.EPOCH
    private val projectsByName = linkedMapOf<String, ProjectRef>()
    private val aliases = linkedMapOf<String, String>()
    private val failedAttempts = linkedMapOf<String, Instant>()
    private val inFlight = linkedMapOf<String, CompletableFuture<ProjectRef?>>()
    private var resolver = FlutterProjectResolver()

    fun currentOwner(): OwnerKey? = synchronized(gate) { owner }

    fun setOwner(newOwner: OwnerKey?) = synchronized(gate) {
        if (owner == newOwner) return@synchronized
        owner = newOwner
        clearLocked()
    }

    fun clear() = synchronized(gate) {
        owner = null
        clearLocked()
    }

    fun needsCatalogRefresh(): Boolean = synchronized(gate) {
        owner != null && Duration.between(catalogFetchedAt, clock()) >= catalogTtl
    }

    fun resolveLocal(filePath: Path): ResolvedFlutterProject {
        val snapshot = synchronized(gate) { resolver }
        return snapshot.resolve(filePath)
    }

    fun refreshCatalog(
        expectedOwner: OwnerKey,
        fetchProjects: () -> List<ProjectRef>,
        fetchAliases: () -> Map<String, String>,
    ) {
        val gen = synchronized(gate) {
            if (owner != expectedOwner) return
            generation
        }

        val fetchedProjects = fetchProjects()
        val fetchedAliases = fetchAliases()

        synchronized(gate) {
            if (generation != gen || owner != expectedOwner) return
            projectsByName.clear()
            for (p in fetchedProjects) {
                if (p.id.isNotBlank() && p.name.isNotBlank()) {
                    projectsByName[norm(p.name)] = p
                }
            }
            aliases.clear()
            for ((k, v) in fetchedAliases) {
                if (k.isNotBlank() && v.isNotBlank()) {
                    aliases[norm(k)] = v.trim()
                }
            }
            catalogFetchedAt = clock()
            rebuildResolverLocked()
        }
    }

    /**
     * Ensures a project exists for [repoName] under [expectedOwner].
     * Deduplicates concurrent callers for the same repo, respects [retryDelay] after failures,
     * and discards results if the active owner changed while the request was in flight.
     */
    fun ensureProject(
        expectedOwner: OwnerKey,
        repoName: String,
        ensureRemote: (String) -> ProjectRef?,
    ): ProjectRef? {
        val trimmed = repoName.trim()
        val key = norm(trimmed)
        if (key.isEmpty()) return null

        val future: CompletableFuture<ProjectRef?>
        val gen: Long
        var isLeader = false

        synchronized(gate) {
            if (owner != expectedOwner) return null
            projectsByName[key]?.let { return it }
            inFlight[key]?.let { existing ->
                future = existing
                gen = generation
                return@synchronized
            }
            val lastFail = failedAttempts[key]
            if (lastFail != null && Duration.between(lastFail, clock()) < retryDelay) {
                return null
            }
            gen = generation
            future = CompletableFuture()
            inFlight[key] = future
            isLeader = true
        }

        if (!isLeader) {
            return runCatching { future.get() }.getOrNull()
        }

        try {
            val project = ensureRemote(trimmed)
            val accepted = synchronized(gate) {
                if (generation != gen || owner != expectedOwner) {
                    null
                } else if (project != null && project.id.isNotBlank() && project.name.isNotBlank()) {
                    projectsByName[key] = project
                    projectsByName[norm(project.name)] = project
                    failedAttempts.remove(key)
                    rebuildResolverLocked()
                    project
                } else {
                    failedAttempts[key] = clock()
                    null
                }
            }
            future.complete(accepted)
            return accepted
        } catch (auth: DeviceAuthException) {
            future.completeExceptionally(auth)
            throw auth
        } catch (err: Throwable) {
            synchronized(gate) {
                if (generation == gen && owner == expectedOwner) {
                    failedAttempts[key] = clock()
                }
            }
            future.complete(null)
            return null
        } finally {
            synchronized(gate) {
                if (generation == gen) {
                    inFlight.remove(key)
                }
            }
        }
    }

    private fun clearLocked() {
        generation++
        catalogFetchedAt = Instant.EPOCH
        projectsByName.clear()
        aliases.clear()
        failedAttempts.clear()
        inFlight.clear()
        rebuildResolverLocked()
    }

    private fun rebuildResolverLocked() {
        val byName = linkedMapOf<String, Pair<String, String>>()
        for ((k, p) in projectsByName) {
            byName[k] = p.id to p.name
        }
        resolver = FlutterProjectResolver(
            serverAliases = HashMap(aliases),
            projectsByName = byName,
        )
    }

    private fun norm(s: String): String = s.trim().replace('\\', '/').lowercase()
}
