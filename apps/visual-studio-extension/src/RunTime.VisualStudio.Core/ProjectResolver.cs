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
        private readonly Dictionary<string, string> _projectNamesById;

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
            _projectNamesById = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            if (projects != null)
            {
                foreach (var p in projects)
                {
                    _projectsByName[Normalize(p.Name)] = p;
                    _projectNamesById[p.Id] = p.Name;
                }
            }
        }

        /// <summary>
        /// Resolves a file inside a Visual Studio solution (with multiple .csproj files),
        /// a multi-solution Git repo, or a loose file outside a solution.
        /// Only populates <see cref="ResolvedProject.RepoName"/> when a Git repository is found;
        /// non-Git folders remain Unassigned unless explicitly mapped or matched by alias/catalog.
        /// </summary>
        public ResolvedProject Resolve(string? documentPath, string? solutionPath)
        {
            var docDir = !string.IsNullOrWhiteSpace(documentPath)
                ? (Directory.Exists(documentPath) ? documentPath : Path.GetDirectoryName(documentPath))
                : null;
            var slnDir = !string.IsNullOrWhiteSpace(solutionPath)
                ? (Directory.Exists(solutionPath) ? solutionPath : Path.GetDirectoryName(solutionPath))
                : null;

            // Prefer the active document's Git root so switching to a file in another repo switches projects;
            // fall back to the solution directory when the document is null or outside Git.
            var gitRoot = (docDir != null ? FindGitRoot(docDir) : null)
                ?? (slnDir != null ? FindGitRoot(slnDir) : null);
            var repoName = gitRoot != null ? ResolveRepoName(gitRoot) : null;
            var slnName = !string.IsNullOrWhiteSpace(solutionPath)
                ? Path.GetFileNameWithoutExtension(solutionPath)
                : null;

            var candidates = new List<string>();
            if (!string.IsNullOrWhiteSpace(repoName)) candidates.Add(repoName!);
            if (!string.IsNullOrWhiteSpace(gitRoot))
            {
                candidates.Add(gitRoot!);
                candidates.Add(Path.GetFileName(gitRoot!));
            }
            if (!string.IsNullOrWhiteSpace(solutionPath)) candidates.Add(solutionPath!);
            if (!string.IsNullOrWhiteSpace(slnName)) candidates.Add(slnName!);

            var defaultLabel = repoName ?? "Unassigned";

            foreach (var c in candidates)
            {
                if (_explicitMappings.TryGetValue(Normalize(c), out var mappedId))
                {
                    var label = _projectNamesById.TryGetValue(mappedId, out var known) ? known : defaultLabel;
                    return new ResolvedProject { ProjectId = mappedId, Label = label, RepoName = repoName, GitRoot = gitRoot };
                }
            }

            foreach (var c in candidates)
            {
                if (_serverAliases.TryGetValue(Normalize(c), out var aliasProjectId))
                {
                    var label = _projectNamesById.TryGetValue(aliasProjectId, out var known) ? known : defaultLabel;
                    return new ResolvedProject { ProjectId = aliasProjectId, Label = label, RepoName = repoName, GitRoot = gitRoot };
                }
            }

            if (!string.IsNullOrWhiteSpace(repoName) && _projectsByName.TryGetValue(Normalize(repoName!), out var proj))
            {
                return new ResolvedProject { ProjectId = proj.Id, Label = proj.Name, RepoName = repoName, GitRoot = gitRoot };
            }

            if (!string.IsNullOrWhiteSpace(slnName) && _projectsByName.TryGetValue(Normalize(slnName!), out var slnProj))
            {
                return new ResolvedProject { ProjectId = slnProj.Id, Label = slnProj.Name, RepoName = repoName, GitRoot = gitRoot };
            }

            return new ResolvedProject { ProjectId = null, Label = defaultLabel, RepoName = repoName, GitRoot = gitRoot };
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
                var dotGit = Path.Combine(gitRoot, ".git");
                var configPath = Path.Combine(dotGit, "config");
                if (File.Exists(dotGit))
                {
                    var pointer = File.ReadAllText(dotGit);
                    var match = Regex.Match(pointer, @"gitdir:\s*(.+)", RegexOptions.IgnoreCase);
                    if (match.Success)
                    {
                        var gitDir = Path.GetFullPath(Path.Combine(gitRoot, match.Groups[1].Value.Trim()));
                        configPath = Path.Combine(gitDir, "config");
                    }
                }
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
                            var qIdx = cleaned.IndexOfAny(new[] { '?', '#' });
                            if (qIdx >= 0) cleaned = cleaned.Substring(0, qIdx);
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
