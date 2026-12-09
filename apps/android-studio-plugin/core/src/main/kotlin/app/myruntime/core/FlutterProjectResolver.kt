package app.myruntime.core

import java.nio.file.Files
import java.nio.file.Path

data class ResolvedFlutterProject(
    val projectId: String?,
    val label: String,
    val appRoot: Path?,
    val gitRoot: Path?,
)

class FlutterProjectResolver(
    private val explicitMappings: Map<String, String> = emptyMap(),
    private val serverAliases: Map<String, String> = emptyMap(),
    private val projectsByName: Map<String, Pair<String, String>> = emptyMap(),
) {
    /**
     * Resolves edits in lib/, test/, android/, ios/, macos/, windows/, web/ to the same
     * Flutter project by walking up to the nearest pubspec.yaml, while supporting
     * multi-app Flutter monorepos and explicit path overrides.
     */
    fun resolve(filePath: Path): ResolvedFlutterProject {
        val startDir = if (Files.isRegularFile(filePath)) filePath.parent else filePath
        val pubspecDir = findAncestorWith(startDir, "pubspec.yaml")
        val gitRoot = findAncestorWith(pubspecDir ?: startDir, ".git")

        val appName = pubspecDir?.let { readPubspecName(it.resolve("pubspec.yaml")) }
        val repoName = gitRoot?.fileName?.toString()
        val isSubAppInMonorepo = pubspecDir != null && gitRoot != null && pubspecDir != gitRoot

        val candidates = buildList {
            if (pubspecDir != null) {
                add(normalize(pubspecDir.toString()))
                add(pubspecDir.fileName.toString())
            }
            if (isSubAppInMonorepo && repoName != null && appName != null) {
                add("$repoName/$appName")
            }
            if (appName != null) add(appName)
            if (repoName != null) add(repoName)
            if (gitRoot != null) add(normalize(gitRoot.toString()))
        }

        val defaultLabel = (if (isSubAppInMonorepo) appName else (repoName ?: appName)) ?: "Unassigned"

        for (c in candidates) {
            explicitMappings[normalize(c)]?.let {
                return ResolvedFlutterProject(it, defaultLabel, pubspecDir, gitRoot)
            }
        }
        for (c in candidates) {
            serverAliases[normalize(c)]?.let {
                return ResolvedFlutterProject(it, defaultLabel, pubspecDir, gitRoot)
            }
        }
        for (c in candidates) {
            projectsByName[normalize(c)]?.let { (id, name) ->
                return ResolvedFlutterProject(id, name, pubspecDir, gitRoot)
            }
        }

        return ResolvedFlutterProject(null, defaultLabel, pubspecDir, gitRoot)
    }

    companion object {
        private val IGNORED_SEGMENTS = listOf(
            "/build/", "/.dart_tool/", "/.gradle/", "/.idea/", "/.git/", "/ephemeral/",
        )
        private val IGNORED_SUFFIXES = listOf(
            ".g.dart", ".freezed.dart", ".gr.dart", ".mocks.dart",
            "generatedpluginregistrant.java", "generatedpluginregistrant.m",
        )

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
