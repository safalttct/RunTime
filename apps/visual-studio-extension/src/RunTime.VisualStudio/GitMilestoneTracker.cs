using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using EnvDTE;
using Microsoft.VisualStudio.Shell;
using RunTime.VisualStudio.Core;

namespace RunTime.VisualStudio
{
    /// <summary>
    /// Visual Studio Git milestones via command completion + .git tip verification.
    ///
    /// Covered (needs live Windows Visual Studio verification):
    /// - Git Changes / Commit All / Commit All and Push (Commit / CommitAndPush commands)
    /// - Push / Sync when the remote tip advances after the command
    ///
    /// Coverage gap: Git run only in the integrated terminal; HEAD moves from
    /// checkout/pull/reset; remote tip moves from fetch alone.
    /// </summary>
    internal sealed class GitMilestoneTracker : IDisposable
    {
        private readonly RunTimePackage _package;
        private DTE? _dte;
        private CommandEvents? _commandEvents;
        private readonly Dictionary<string, string> _lastRemoteTip = new(StringComparer.OrdinalIgnoreCase);
        private readonly Dictionary<string, DateTimeOffset> _pushArmedUntil = new(StringComparer.OrdinalIgnoreCase);
        private bool _disposed;

        public GitMilestoneTracker(RunTimePackage package)
        {
            _package = package;
        }

        public void Start(DTE dte)
        {
            ThreadHelper.ThrowIfNotOnUIThread();
            _dte = dte;
            _commandEvents = dte.Events.CommandEvents;
            _commandEvents.AfterExecute += OnAfterExecute;
        }

        public void Dispose()
        {
            if (_disposed) return;
            _disposed = true;
            if (_commandEvents != null)
            {
                ThreadHelper.ThrowIfNotOnUIThread();
                _commandEvents.AfterExecute -= OnAfterExecute;
                _commandEvents = null;
            }
        }

        private void OnAfterExecute(string guid, int id, object customIn, object customOut)
        {
            ThreadHelper.ThrowIfNotOnUIThread();
            var name = ResolveCommandName(guid, id);
            if (string.IsNullOrEmpty(name)) return;

            var isCommit =
                name.IndexOf("Commit", StringComparison.OrdinalIgnoreCase) >= 0 &&
                name.IndexOf("Git", StringComparison.OrdinalIgnoreCase) >= 0;
            var isPush =
                (name.IndexOf("Push", StringComparison.OrdinalIgnoreCase) >= 0 ||
                 name.IndexOf("Sync", StringComparison.OrdinalIgnoreCase) >= 0) &&
                name.IndexOf("Git", StringComparison.OrdinalIgnoreCase) >= 0;

            if (!isCommit && !isPush) return;

            foreach (var repoRoot in DiscoverGitRoots())
            {
                if (isCommit)
                {
                    var head = ReadHeadCommit(repoRoot);
                    if (!string.IsNullOrWhiteSpace(head))
                    {
                        _package.EnqueueGitMilestone("commit", repoRoot, head!);
                        ArmPush(repoRoot);
                    }
                }

                if (isPush)
                {
                    ArmPush(repoRoot);
                    SchedulePushCheck(repoRoot);
                }
            }
        }

        private void SchedulePushCheck(string repoRoot)
        {
            var before = ReadUpstreamTip(repoRoot);
            var key = Normalize(repoRoot);
            if (!string.IsNullOrWhiteSpace(before))
            {
                _lastRemoteTip[key] = before!;
            }
            System.Threading.Tasks.Task.Run(async () =>
            {
                for (var i = 0; i < 10; i++)
                {
                    await System.Threading.Tasks.Task.Delay(500).ConfigureAwait(false);
                    var tip = ReadUpstreamTip(repoRoot);
                    if (string.IsNullOrWhiteSpace(tip)) continue;
                    _lastRemoteTip.TryGetValue(key, out var previous);
                    if (!string.IsNullOrEmpty(previous) && previous != tip && ConsumePush(repoRoot))
                    {
                        _lastRemoteTip[key] = tip!;
                        _package.EnqueueGitMilestone("push", repoRoot, tip!);
                        return;
                    }
                    if (!string.IsNullOrEmpty(tip))
                    {
                        _lastRemoteTip[key] = tip!;
                    }
                }
            });
        }

        private void ArmPush(string repoRoot)
        {
            _pushArmedUntil[Normalize(repoRoot)] = DateTimeOffset.UtcNow.AddSeconds(90);
            var tip = ReadUpstreamTip(repoRoot);
            if (!string.IsNullOrWhiteSpace(tip))
            {
                _lastRemoteTip[Normalize(repoRoot)] = tip!;
            }
        }

        private bool ConsumePush(string repoRoot)
        {
            var key = Normalize(repoRoot);
            if (!_pushArmedUntil.TryGetValue(key, out var until)) return false;
            _pushArmedUntil.Remove(key);
            return DateTimeOffset.UtcNow <= until;
        }

        private string? ResolveCommandName(string guid, int id)
        {
            try
            {
                ThreadHelper.ThrowIfNotOnUIThread();
                if (_dte == null) return null;
                var command = _dte.Commands.Item(guid, id);
                return command?.Name;
            }
            catch
            {
                return null;
            }
        }

        private IEnumerable<string> DiscoverGitRoots()
        {
            var roots = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            var solutionPath = _package.SolutionPath;
            if (!string.IsNullOrWhiteSpace(solutionPath))
            {
                var root = FindGitRoot(Path.GetDirectoryName(solutionPath) ?? solutionPath);
                if (root != null) roots.Add(root);
            }
            var lastFile = _package.LastFilePath;
            if (!string.IsNullOrWhiteSpace(lastFile))
            {
                var root = FindGitRoot(Path.GetDirectoryName(lastFile) ?? lastFile);
                if (root != null) roots.Add(root);
            }
            return roots;
        }

        private static string? FindGitRoot(string start)
        {
            var dir = start;
            for (var i = 0; i < 40; i++)
            {
                if (Directory.Exists(Path.Combine(dir, ".git")) || File.Exists(Path.Combine(dir, ".git")))
                {
                    return dir;
                }
                var parent = Path.GetDirectoryName(dir);
                if (string.IsNullOrEmpty(parent) || parent == dir) break;
                dir = parent;
            }
            return null;
        }

        private static string? ReadHeadCommit(string repoRoot)
        {
            try
            {
                var headPath = Path.Combine(repoRoot, ".git", "HEAD");
                if (!File.Exists(headPath))
                {
                    // gitfile pointer
                    var gitfile = Path.Combine(repoRoot, ".git");
                    if (File.Exists(gitfile))
                    {
                        var line = File.ReadAllText(gitfile).Trim();
                        if (line.StartsWith("gitdir:", StringComparison.OrdinalIgnoreCase))
                        {
                            var gitDir = line.Substring("gitdir:".Length).Trim();
                            if (!Path.IsPathRooted(gitDir)) gitDir = Path.GetFullPath(Path.Combine(repoRoot, gitDir));
                            headPath = Path.Combine(gitDir, "HEAD");
                        }
                    }
                }
                if (!File.Exists(headPath)) return null;
                var raw = File.ReadAllText(headPath).Trim();
                if (raw.StartsWith("ref:", StringComparison.OrdinalIgnoreCase))
                {
                    var refName = raw.Substring(4).Trim();
                    var gitDir = Path.GetDirectoryName(headPath)!;
                    var refPath = Path.Combine(gitDir, refName.Replace('/', Path.DirectorySeparatorChar));
                    return File.Exists(refPath) ? File.ReadAllText(refPath).Trim() : null;
                }
                return raw.Length >= 7 ? raw : null;
            }
            catch
            {
                return null;
            }
        }

        private static string? ReadUpstreamTip(string repoRoot)
        {
            try
            {
                var head = ReadHeadCommit(repoRoot);
                // Prefer refs/remotes/origin/<branch>
                var headPath = Path.Combine(repoRoot, ".git", "HEAD");
                if (!File.Exists(headPath)) return head;
                var raw = File.ReadAllText(headPath).Trim();
                if (!raw.StartsWith("ref:", StringComparison.OrdinalIgnoreCase)) return head;
                var branch = raw.Substring(4).Trim();
                if (branch.StartsWith("refs/heads/", StringComparison.OrdinalIgnoreCase))
                {
                    branch = branch.Substring("refs/heads/".Length);
                }
                var remoteRef = Path.Combine(repoRoot, ".git", "refs", "remotes", "origin", branch);
                if (File.Exists(remoteRef)) return File.ReadAllText(remoteRef).Trim();
                return head;
            }
            catch
            {
                return null;
            }
        }

        private static string Normalize(string value) =>
            value.Replace('\\', '/').TrimEnd('/').ToLowerInvariant();
    }
}
