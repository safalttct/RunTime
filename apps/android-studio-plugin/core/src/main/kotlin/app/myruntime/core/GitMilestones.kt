package app.myruntime.core

import java.security.MessageDigest
import java.util.UUID

object GitMilestones {
    const val TYPE_COMMIT = "git_commit"
    const val TYPE_PUSH = "git_push"

    fun isMilestone(type: String): Boolean = type == TYPE_COMMIT || type == TYPE_PUSH

    data class Decision(val kind: String, val tipOrCommitId: String)

    fun decide(
        commitSucceeded: Boolean,
        commitId: String?,
        pushSucceeded: Boolean,
        remoteAdvanced: Boolean,
        remoteTip: String?,
    ): List<Decision> {
        val out = mutableListOf<Decision>()
        val commit = commitId?.trim().orEmpty()
        if (commitSucceeded && commit.isNotEmpty()) {
            out += Decision("commit", commit)
        }
        val tip = remoteTip?.trim().orEmpty()
        if (pushSucceeded && remoteAdvanced && tip.isNotEmpty()) {
            out += Decision("push", tip)
        }
        return out
    }

    fun sessionId(kind: String, repoKey: String, tipOrCommitId: String): String {
        val tip = tipOrCommitId.trim().lowercase()
        val repo = normalizeRepoKey(repoKey)
        if (tip.isEmpty() || repo.isEmpty()) return ""
        return "git:$kind:${fnvHex("$repo\u0000$tip")}"
    }

    fun eventId(sessionId: String): String {
        if (sessionId.isEmpty()) return ""
        val digest = MessageDigest.getInstance("SHA-256")
            .digest("runtime-git-milestone\u0000$sessionId".toByteArray(Charsets.UTF_8))
        // UUID version 5 style
        digest[6] = ((digest[6].toInt() and 0x0f) or 0x50).toByte()
        digest[8] = ((digest[8].toInt() and 0x3f) or 0x80).toByte()
        val hex = digest.joinToString("") { "%02x".format(it) }
        return "${hex.substring(0, 8)}-${hex.substring(8, 12)}-${hex.substring(12, 16)}-${hex.substring(16, 20)}-${hex.substring(20, 32)}"
    }

    fun buildEvent(
        kind: String,
        repoKey: String,
        tipOrCommitId: String,
        projectId: String?,
        occurredAtIso: String,
    ): ActivityEvent? {
        val sessionId = sessionId(kind, repoKey, tipOrCommitId)
        val id = eventId(sessionId)
        if (sessionId.isEmpty() || id.isEmpty()) return null
        return ActivityEvent(
            id = id,
            occurredAt = occurredAtIso,
            source = "editor",
            type = if (kind == "push") TYPE_PUSH else TYPE_COMMIT,
            projectId = projectId,
            sessionId = sessionId,
        )
    }

    private fun normalizeRepoKey(value: String): String =
        value.trim().replace('\\', '/').trimEnd('/').lowercase()

    private fun fnvHex(input: String): String {
        var h = 0x811c9dc5L
        for (ch in input) {
            h = h xor ch.code.toLong()
            h = (h * 0x01000193L) and 0xffffffffL
        }
        return "%08x".format(h)
    }

    fun isValidUuid(id: String): Boolean =
        runCatching { UUID.fromString(id); true }.getOrDefault(false)
}
