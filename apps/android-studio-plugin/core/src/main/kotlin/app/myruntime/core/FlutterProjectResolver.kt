package app.myruntime.core

import java.nio.file.Files
import java.nio.file.Path

data class ResolvedFlutterProject(
    val projectId: String?,
    val label: String,
    val appRoot: Path?,
    val gitRoot: Path?,
    val repoName: String? = null,
)

class FlutterProjectResolver(
    private val explicitMappings: Map<String, String> = emptyMap(),
    private val serverAliases: Map<String, String> = emptyMap(),
    private val projectsByName: Map<String, Pair<String, String>> = emptyMap(),
) {
    private val normalizedExplicit = explicitMappings.entries.associate { normalize(it.key) to it.value }
    private val normalizedAliases = serverAliases.entries.associate { normalize(it.key) to it.value }
    private val normalizedProjects = projectsByName.entries.associate { normalize(it.key) to it.value }
    private val projectNamesById = projectsByName.values.associate { it.first to it.second }

    /**
     * Resolves edits in lib/, test/, android/, ios/, macos/, windows/, web/ to the same
     * Flutter project by walking up to the nearest pubspec.yaml and Git root, while supporting
     * multi-app Flutter monorepos and explicit path overrides.
     * Only populates [ResolvedFlutterProject.repoName] when a Git repository is present;
     * non-Git folders remain Unassigned unless explicitly mapped or matched by alias/catalog.
     */
    fun resolve(filePath: Path): ResolvedFlutterProject {
        val normalizedPath = filePath.toAbsolutePath().normalize()
        val startDir = if (Files.isDirectory(normalizedPath)) normalizedPath else normalizedPath.parent
        val pubspecDir = findAncestorWith(startDir, "pubspec.yaml")
        val gitRoot = findAncestorWith(startDir, ".git") ?: pubspecDir?.let { findAncestorWith(it, ".git") }

        val appName = pubspecDir?.let { readPubspecName(it.resolve("pubspec.yaml")) }
        val repoName = gitRoot?.let { resolveRepoName(it) }
        val isSubAppInMonorepo = pubspecDir != null && gitRoot != null && pubspecDir != gitRoot

        val candidates = buildList {
            if (pubspecDir != null) {
                add(normalize(pubspecDir.toString()))
                add(pubspecDir.fileName.toString())
            }
            if (isSubAppInMonorepo && repoName != null && appName != null) {
                add("$repoName/$appName")
            }
            if (repoName != null) add(repoName)
            if (appName != null) add(appName)
            if (gitRoot != null) {
                add(normalize(gitRoot.toString()))
                gitRoot.fileName?.toString()?.let { add(it) }
            }
        }

        val defaultLabel = (if (isSubAppInMonorepo) appName ?: repoName else repoName) ?: "Unassigned"

        for (c in candidates) {
            normalizedExplicit[normalize(c)]?.let { id ->
                return ResolvedFlutterProject(id, projectNamesById[id] ?: defaultLabel, pubspecDir, gitRoot, repoName)
            }
        }
        for (c in candidates) {
            normalizedAliases[normalize(c)]?.let { id ->
                return ResolvedFlutterProject(id, projectNamesById[id] ?: defaultLabel, pubspecDir, gitRoot, repoName)
            }
        }
        for (c in candidates) {
            normalizedProjects[normalize(c)]?.let { (id, name) ->
                return ResolvedFlutterProject(id, name, pubspecDir, gitRoot, repoName)
            }
        }

        return ResolvedFlutterProject(null, defaultLabel, pubspecDir, gitRoot, repoName)
    }

    companion object {
        private val IGNORED_SEGMENTS = listOf(
            "/build/", "/.dart_tool/", "/.gradle/", "/.idea/", "/.git/", "/ephemeral/",
        )
        private val IGNORED_SUFFIXES = listOf(
            ".g.dart", ".freezed.dart", ".gr.dart", ".mocks.dart",
            "generatedpluginregistrant.java", "generatedpluginregistrant.m",
        )
        private val REMOTE_ORIGIN_REGEX = Regex(
            """\[remote\s+"origin"]([\s\S]*?)(?=\n\[|$)""",
            RegexOption.IGNORE_CASE,
        )
        private val URL_LINE_REGEX = Regex(
            """^\s*url\s*=\s*(.+)$""",
            setOf(RegexOption.MULTILINE, RegexOption.IGNORE_CASE),
        )
        private val GITDIR_REGEX = Regex("""gitdir:\s*(.+)""", RegexOption.IGNORE_CASE)

        fun isIgnoredGeneratedOrBuildPath(rawPath: String?): Boolean {
            if (rawPath.isNullOrBlank()) return true
            val norm = rawPath.replace('\\', '/').lowercase()
            if (IGNORED_SEGMENTS.any { norm.contains(it) }) return true
            return IGNORED_SUFFIXES.any { norm.endsWith(it) }
        }

        private fun normalize(v: String) = v.trim().replace('\\', '/').lowercase()

        private fun findAncestorWith(start: Path?, marker: String): Path? {
            var cur = start
            repeat(40) {
                if (cur == null) return null
                if (Files.exists(cur!!.resolve(marker))) return cur
                cur = cur!!.parent
            }
            return null
        }

        private fun resolveRepoName(gitRoot: Path): String? {
            runCatching {
                val dotGit = gitRoot.resolve(".git")
                var configPath = dotGit.resolve("config")
                if (Files.isRegularFile(dotGit)) {
                    val pointer = Files.readString(dotGit)
                    val match = GITDIR_REGEX.find(pointer)
                    if (match != null) {
                        val gitDir = gitRoot.resolve(match.groupValues[1].trim()).normalize()
                        configPath = gitDir.resolve("config")
                        if (!Files.isRegularFile(configPath)) {
                            val commonDirFile = gitDir.resolve("commondir")
                            if (Files.isRegularFile(commonDirFile)) {
                                val rel = Files.readString(commonDirFile).trim()
                                if (rel.isNotEmpty()) {
                                    configPath = gitDir.resolve(rel).normalize().resolve("config")
                                }
                            }
                        }
                    }
                }
                if (Files.isRegularFile(configPath)) {
                    val text = Files.readString(configPath)
                    val block = REMOTE_ORIGIN_REGEX.find(text)
                    val urlMatch = block?.let { URL_LINE_REGEX.find(it.groupValues[1]) }
                    val rawUrl = urlMatch?.groupValues?.get(1)?.trim()
                    if (!rawUrl.isNullOrEmpty()) {
                        val noQuery = rawUrl.substringBefore('?').substringBefore('#')
                        val cleaned = if (noQuery.endsWith(".git", ignoreCase = true)) {
                            noQuery.dropLast(4)
                        } else {
                            noQuery
                        }
                        val lastPart = cleaned.split('/', ':').lastOrNull { it.isNotBlank() }
                        if (!lastPart.isNullOrBlank()) return lastPart
                    }
                }
            }
            return gitRoot.fileName?.toString()?.takeIf { it.isNotBlank() }
        }

        private fun readPubspecName(pubspec: Path): String? = runCatching {
            Files.readAllLines(pubspec)
                .firstOrNull { it.trimStart().startsWith("name:") }
                ?.substringAfter("name:")
                ?.trim()
                ?.trim('"', '\'')
                ?.takeIf { it.isNotEmpty() }
        }.getOrNull()
    }
}
