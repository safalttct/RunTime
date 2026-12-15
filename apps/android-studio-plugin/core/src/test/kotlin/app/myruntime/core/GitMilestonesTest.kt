package app.myruntime.core

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotEquals
import kotlin.test.assertTrue

class GitMilestonesTest {
    @Test
    fun acceptanceThreeCommitsOnePush() {
        val repo = "/tmp/flutter-app"
        val commitIds = listOf("aaa", "bbb", "ccc")
        val commitEventIds = commitIds.map { id ->
            val decisions = GitMilestones.decide(
                commitSucceeded = true,
                commitId = id,
                pushSucceeded = false,
                remoteAdvanced = false,
                remoteTip = null,
            )
            assertEquals(1, decisions.size)
            GitMilestones.eventId(GitMilestones.sessionId("commit", repo, id))
        }
        assertEquals(3, commitEventIds.toSet().size)

        val push = GitMilestones.decide(
            commitSucceeded = false,
            commitId = null,
            pushSucceeded = true,
            remoteAdvanced = true,
            remoteTip = "ccc",
        )
        assertEquals(listOf("push"), push.map { it.kind })

        val upToDate = GitMilestones.decide(
            commitSucceeded = false,
            commitId = null,
            pushSucceeded = true,
            remoteAdvanced = false,
            remoteTip = "ccc",
        )
        assertTrue(upToDate.isEmpty())
    }

    @Test
    fun sameCommitSameIdAcrossPathForms() {
        val a = GitMilestones.eventId(GitMilestones.sessionId("commit", "D:\\GitHub\\App", "deadbeef"))
        val b = GitMilestones.eventId(GitMilestones.sessionId("commit", "d:/github/app", "DEADBEEF"))
        assertEquals(a, b)
        assertNotEquals(
            a,
            GitMilestones.eventId(GitMilestones.sessionId("push", "d:/github/app", "deadbeef")),
        )
    }
}
