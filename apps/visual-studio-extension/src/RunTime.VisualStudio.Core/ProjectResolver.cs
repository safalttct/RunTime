using System;
using System.Collections.Generic;
using System.IO;
using System.Text.RegularExpressions;

namespace RunTime.VisualStudio.Core
{
    /// <summary>A team project as returned by the portal (id + display name).</summary>
    public sealed class ProjectRef
    {
        public ProjectRef(string id, string name)
        {
            Id = id;
            Name = name;
        }

        public string Id { get; }
        public string Name { get; }
    }

    public sealed class ResolvedProject
    {
        public string? ProjectId { get; set; }
        public string Label { get; set; } = "Unassigned";
        public string? RepoName { get; set; }
        public string? GitRoot { get; set; }
    }

    public sealed class ProjectResolver
    {
        private readonly Dictionary<string, string> _explicitMappings;
        private readonly Dictionary<string, string> _serverAliases;
        private readonly Dictionary<string, (string Id, string Name)> _projectsByName;

        public ProjectResolver(
            IDictionary<string, string>? explicitMappings = null,
            IDictionary<string, string>? serverAliases = null,
            IEnumerable<(string Id, string Name)>? projects = null)
        {
            _explicitMappings = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            if (explicitMappings != null)
            {
                foreach (var kv in explicitMappings) _explicitMappings[Normalize(kv.Key)] = kv.Value;
            }

            _serverAliases = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            if (serverAliases != null)
            {
                foreach (var kv in serverAliases) _serverAliases[Normalize(kv.Key)] = kv.Value;
            }

            _projectsByName = new Dictionary<string, (string, string)>(StringComparer.OrdinalIgnoreCase);
            if (projects != null)
            {
                foreach (var p in projects) _projectsByName[Normalize(p.Name)] = p;
            }
        }

        /// <summary>
        /// Resolves a file inside a Visual Studio solution (with multiple .csproj files),
        /// a multi-solution Git repo, or a loose file outside a solution.
        /// </summary>
        public ResolvedProject Resolve(string? documentPath, string? solutionPath)
        {
            var anchorDir = !string.IsNullOrWhiteSpace(solutionPath)
                ? Path.GetDirectoryName(solutionPath)
                : (!string.IsNullOrWhiteSpace(documentPath) ? Path.GetDirectoryName(documentPath) : null);

            var gitRoot = anchorDir != null ? FindGitRoot(anchorDir) : null;
            var repoName = gitRoot != null ? ResolveRepoName(gitRoot) : null;
            var slnName = !string.IsNullOrWhiteSpace(solutionPath)
                ? Path.GetFileNameWithoutExtension(solutionPath)
                : null;

            var candidates = new List<string>();
            if (!string.IsNullOrWhiteSpace(solutionPath)) candidates.Add(solutionPath!);
            if (!string.IsNullOrWhiteSpace(slnName)) candidates.Add(slnName!);
            if (!string.IsNullOrWhiteSpace(repoName)) candidates.Add(repoName!);
            if (!string.IsNullOrWhiteSpace(gitRoot))
            {
                candidates.Add(gitRoot!);
                candidates.Add(Path.GetFileName(gitRoot!));
            }

            var defaultLabel = repoName ?? slnName ?? "Unassigned";

            foreach (var c in candidates)
            {
                if (_explicitMappings.TryGetValue(Normalize(c), out var mappedId))
                {
                    return new ResolvedProject { ProjectId = mappedId, Label = defaultLabel, RepoName = repoName, GitRoot = gitRoot };
                }
            }

            foreach (var c in candidates)
            {
                if (_serverAliases.TryGetValue(Normalize(c), out var aliasProjectId))
                {
                    return new ResolvedProject { ProjectId = aliasProjectId, Label = defaultLabel, RepoName = repoName, GitRoot = gitRoot };
                }
            }

            if (!string.IsNullOrWhiteSpace(repoName) && _projectsByName.TryGetValue(Normalize(repoName!), out var proj))
            {
                return new ResolvedProject { ProjectId = proj.Id, Label = proj.Name, RepoName = repoName, GitRoot = gitRoot };
            }

            if (!string.IsNullOrWhiteSpace(slnName) && _projectsByName.TryGetValue(Normalize(slnName!), out var slnProj))
            {
                return new ResolvedProject { ProjectId = slnProj.Id, Label = slnProj.Name, RepoName = repoName ?? slnName, GitRoot = gitRoot };
            }

            return new ResolvedProject { ProjectId = null, Label = defaultLabel, RepoName = repoName ?? slnName, GitRoot = gitRoot };
        }

        public static bool IsIgnoredBuildPath(string? filePath)
        {
            if (string.IsNullOrWhiteSpace(filePath)) return true;
            var norm = filePath!.Replace('\\', '/').ToLowerInvariant();
            return norm.Contains("/obj/") || norm.Contains("/bin/") || norm.Contains("/.vs/") || norm.Contains("/.git/");
        }

        private static string Normalize(string v) => v.Trim().Replace('\\', '/').ToLowerInvariant();

        private static string? FindGitRoot(string startDir)
        {
            var dir = startDir;
            for (int i = 0; i < 40 && !string.IsNullOrEmpty(dir); i++)
            {
                var dotGit = Path.Combine(dir, ".git");
                if (Directory.Exists(dotGit) || File.Exists(dotGit)) return dir;
                var parent = Path.GetDirectoryName(dir);
                if (parent == dir) break;
                dir = parent;
            }
            return null;
        }

        private static string? ResolveRepoName(string gitRoot)
        {
            try
            {
                var configPath = Path.Combine(gitRoot, ".git", "config");
                if (File.Exists(configPath))
                {
                    var text = File.ReadAllText(configPath);
                    var block = Regex.Match(text, @"\[remote\s+""origin""\]([\s\S]*?)(?=\n\[|$)", RegexOptions.IgnoreCase);
                    if (block.Success)
                    {
                        var url = Regex.Match(block.Groups[1].Value, @"^\s*url\s*=\s*(.+)$", RegexOptions.Multiline | RegexOptions.IgnoreCase);
                        if (url.Success)
                        {
                            var cleaned = url.Groups[1].Value.Trim();
                            if (cleaned.EndsWith(".git", StringComparison.OrdinalIgnoreCase))
                                cleaned = cleaned.Substring(0, cleaned.Length - 4);
                            var parts = cleaned.Split(new[] { '/', ':' }, StringSplitOptions.RemoveEmptyEntries);
                            if (parts.Length > 0) return parts[parts.Length - 1];
                        }
                    }
                }
            }
            catch { }
            return Path.GetFileName(gitRoot);
        }
    }
}
