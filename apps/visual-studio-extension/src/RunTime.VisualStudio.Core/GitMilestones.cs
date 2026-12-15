using System;
using System.Collections.Generic;
using System.Security.Cryptography;
using System.Text;

namespace RunTime.VisualStudio.Core
{
    /// <summary>
    /// Zero-minute Git milestones shared with other IDE clients.
    /// </summary>
    public static class GitMilestones
    {
        public const string TypeCommit = "git_commit";
        public const string TypePush = "git_push";

        public sealed class Decision
        {
            public Decision(string kind, string tipOrCommitId)
            {
                Kind = kind;
                TipOrCommitId = tipOrCommitId;
            }

            public string Kind { get; }
            public string TipOrCommitId { get; }
        }

        public static bool IsMilestone(string type) =>
            type == TypeCommit || type == TypePush;

        public static IReadOnlyList<Decision> Decide(
            bool commitSucceeded,
            string? commitId,
            bool pushSucceeded,
            bool remoteAdvanced,
            string? remoteTip)
        {
            var list = new List<Decision>();
            if (commitSucceeded && !string.IsNullOrWhiteSpace(commitId))
            {
                list.Add(new Decision("commit", commitId!.Trim()));
            }
            if (pushSucceeded && remoteAdvanced && !string.IsNullOrWhiteSpace(remoteTip))
            {
                list.Add(new Decision("push", remoteTip!.Trim()));
            }
            return list;
        }

        public static string SessionId(string kind, string repoKey, string tipOrCommitId)
        {
            var tip = (tipOrCommitId ?? string.Empty).Trim().ToLowerInvariant();
            var repo = NormalizeRepoKey(repoKey);
            if (tip.Length == 0 || repo.Length == 0) return string.Empty;
            return $"git:{kind}:{FnvHex(repo + "\0" + tip)}";
        }

        public static string EventId(string sessionId)
        {
            if (string.IsNullOrEmpty(sessionId)) return string.Empty;
            using var sha = SHA256.Create();
            var digest = sha.ComputeHash(Encoding.UTF8.GetBytes("runtime-git-milestone\0" + sessionId));
            digest[6] = (byte)((digest[6] & 0x0f) | 0x50);
            digest[8] = (byte)((digest[8] & 0x3f) | 0x80);
            var hex = BitConverter.ToString(digest).Replace("-", string.Empty).ToLowerInvariant();
            return $"{hex.Substring(0, 8)}-{hex.Substring(8, 12)}-{hex.Substring(12, 16)}-{hex.Substring(16, 20)}-{hex.Substring(20, 32)}";
        }

        public static ActivityEvent? BuildEvent(
            string kind,
            string repoKey,
            string tipOrCommitId,
            string? projectId,
            DateTimeOffset occurredAt)
        {
            var sessionId = SessionId(kind, repoKey, tipOrCommitId);
            var id = EventId(sessionId);
            if (string.IsNullOrEmpty(sessionId) || string.IsNullOrEmpty(id)) return null;
            return new ActivityEvent
            {
                Id = id,
                OccurredAt = occurredAt.UtcDateTime.ToString("o"),
                Source = "editor",
                Type = kind == "push" ? TypePush : TypeCommit,
                ProjectId = projectId,
                SessionId = sessionId,
            };
        }

        private static string NormalizeRepoKey(string value) =>
            (value ?? string.Empty).Trim().Replace('\\', '/').TrimEnd('/').ToLowerInvariant();

        private static string FnvHex(string input)
        {
            unchecked
            {
                uint h = 0x811c9dc5;
                foreach (var ch in input)
                {
                    h ^= ch;
                    h *= 0x01000193;
                }
                return h.ToString("x8");
            }
        }
    }
}
