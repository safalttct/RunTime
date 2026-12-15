package app.myruntime.androidstudio

import app.myruntime.core.GitMilestones
import com.intellij.openapi.diagnostic.Logger
import com.intellij.openapi.project.Project
import com.intellij.openapi.vcs.CheckinProjectPanel
import com.intellij.openapi.vcs.changes.CommitContext
import com.intellij.openapi.vcs.checkin.CheckinHandler
import com.intellij.openapi.vcs.checkin.CheckinHandlerFactory
import com.intellij.openapi.vfs.VirtualFile
import git4idea.repo.GitRepository
import git4idea.repo.GitRepositoryManager
import java.nio.file.Path
import java.time.Instant

/**
 * Android Studio / IntelliJ Git milestones.
 *
 * Covered when verified through the VCS UI:
 * - Commit tool window / Commit (CheckinHandler.checkinSuccessful)
 * - Commit and Push (commit handler + later push tip advance with intent)
 * - Push action (remote tip advance after an armed push intent)
 *
 * Coverage gap (not counted): Git run only in the terminal; HEAD moves from
 * checkout/pull/reset; remote tip moves from fetch alone.
 *
 * Needs a live Android Studio test: Commit, Commit and Push, Push, Flutter root vs android/.
 */
class RuntimeGitCheckinHandlerFactory : CheckinHandlerFactory() {
    override fun createHandler(panel: CheckinProjectPanel, commitContext: CommitContext): CheckinHandler {
        return object : CheckinHandler() {
            override fun checkinSuccessful() {
                val project = panel.project
                val roots = panel.roots.mapNotNull { it.path }
                val service = RunTimeAppService.getInstance()
                for (root in roots.ifEmpty { listOfNotNull(project.basePath) }) {
                    service.onGitCommitSuccess(project, root)
                }
            }
        }
    }
}

object GitPushIntent {
    private val untilByRepo = java.util.concurrent.ConcurrentHashMap<String, Long>()

    fun arm(repoPath: String, ttlMs: Long = 90_000) {
        untilByRepo[normalize(repoPath)] = System.currentTimeMillis() + ttlMs
    }

    fun armAll(project: Project, ttlMs: Long = 90_000) {
        val manager = GitRepositoryManager.getInstance(project)
        for (repo in manager.repositories) {
            arm(repo.root.path, ttlMs)
        }
    }

    fun consume(repoPath: String): Boolean {
        val key = normalize(repoPath)
        val until = untilByRepo.remove(key) ?: return false
        return System.currentTimeMillis() <= until
    }

    private fun normalize(value: String): String =
        value.replace('\\', '/').trimEnd('/').lowercase()
}

/**
 * Observes Git repository updates. Emits a push milestone only when a push was
 * recently armed and the upstream tip advanced.
 */
class GitRepoChangeBridge(
    private val project: Project,
    private val onPush: (repoRoot: String, tip: String) -> Unit,
) {
    private val log = Logger.getInstance(GitRepoChangeBridge::class.java)
    private val lastTip = java.util.concurrent.ConcurrentHashMap<String, String>()

    fun start() {
        val manager = GitRepositoryManager.getInstance(project)
        for (repo in manager.repositories) {
            lastTip[normalize(repo.root.path)] = currentUpstreamTip(repo).orEmpty()
        }
        project.messageBus.connect().subscribe(
            GitRepository.GIT_REPO_CHANGE,
            GitRepository.GitRepositoryChangeListener { repo ->
                handle(repo)
            },
        )
    }

    private fun handle(repo: GitRepository) {
        val root = repo.root.path
        val key = normalize(root)
        val tip = currentUpstreamTip(repo) ?: return
        val previous = lastTip[key]
        lastTip[key] = tip
        if (previous.isNullOrEmpty() || previous == tip) return
        if (!GitPushIntent.consume(root)) {
            // Fetch / pull / other tip moves — ignore.
            return
        }
        log.info("RunTime: git push tip advanced for $root")
        onPush(root, tip)
    }

    private fun currentUpstreamTip(repo: GitRepository): String? {
        val local = repo.currentBranch ?: return null
        val track = repo.branchTrackInfoMap[local.name] ?: return repo.currentRevision
        return repo.branches.getHash(track.remoteBranch)?.asString() ?: repo.currentRevision
    }

    private fun normalize(value: String): String =
        value.replace('\\', '/').trimEnd('/').lowercase()
}
