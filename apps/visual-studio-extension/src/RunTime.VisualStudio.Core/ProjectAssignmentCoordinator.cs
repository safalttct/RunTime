using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Threading;
using System.Threading.Tasks;

namespace RunTime.VisualStudio.Core
{
    /// <summary>
    /// Coordinates owner-scoped project catalog caching, single-flight POST /projects resolution,
    /// retry backoff on failure/offline, and account-switch invalidation.
    /// </summary>
    public sealed class ProjectAssignmentCoordinator
    {
        private readonly object _gate = new object();
        private readonly Func<DateTimeOffset> _clock;
        private readonly TimeSpan _retryDelay;
        private readonly TimeSpan _catalogTtl;

        private OwnerKey? _owner;
        private long _generation;
        private DateTimeOffset _catalogFetchedUtc = DateTimeOffset.MinValue;
        private readonly Dictionary<string, ProjectRef> _projectsByName =
            new Dictionary<string, ProjectRef>(StringComparer.OrdinalIgnoreCase);
        private readonly Dictionary<string, string> _aliases =
            new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        private readonly Dictionary<string, DateTimeOffset> _failedAttempts =
            new Dictionary<string, DateTimeOffset>(StringComparer.OrdinalIgnoreCase);
        private readonly Dictionary<string, Task<ProjectRef?>> _inFlight =
            new Dictionary<string, Task<ProjectRef?>>(StringComparer.OrdinalIgnoreCase);
        private ProjectResolver _resolver = new ProjectResolver();

        public ProjectAssignmentCoordinator(
            Func<DateTimeOffset>? clock = null,
            TimeSpan? retryDelay = null,
            TimeSpan? catalogTtl = null)
        {
            _clock = clock ?? (() => DateTimeOffset.UtcNow);
            _retryDelay = retryDelay ?? TimeSpan.FromSeconds(60);
            _catalogTtl = catalogTtl ?? TimeSpan.FromMinutes(15);
        }

        public OwnerKey? CurrentOwner
        {
            get { lock (_gate) return _owner; }
        }

        /// <summary>
        /// Sets or clears the active owner. Switching accounts or signing out clears all cached
        /// projects/aliases and bumps the generation so in-flight requests for the old owner are discarded.
        /// </summary>
        public void SetOwner(OwnerKey? owner)
        {
            lock (_gate)
            {
                if (Equals(_owner, owner)) return;
                _owner = owner;
                ClearLocked();
            }
        }

        public void Clear()
        {
            lock (_gate)
            {
                _owner = null;
                ClearLocked();
            }
        }

        public bool NeedsCatalogRefresh()
        {
            lock (_gate)
            {
                return _owner != null && (_clock() - _catalogFetchedUtc) >= _catalogTtl;
            }
        }

        public ResolvedProject ResolveLocal(string? documentPath, string? solutionPath)
        {
            ProjectResolver snapshot;
            lock (_gate) snapshot = _resolver;
            return snapshot.Resolve(documentPath, solutionPath);
        }

        public async Task RefreshCatalogAsync(
            OwnerKey owner,
            Func<CancellationToken, Task<IReadOnlyList<ProjectRef>>> fetchProjects,
            Func<CancellationToken, Task<IReadOnlyDictionary<string, string>>> fetchAliases,
            CancellationToken ct = default)
        {
            long gen;
            lock (_gate)
            {
                if (!Equals(_owner, owner)) return;
                gen = _generation;
            }

            var projectsTask = fetchProjects(ct);
            var aliasesTask = fetchAliases(ct);
            await Task.WhenAll(projectsTask, aliasesTask).ConfigureAwait(false);

            var projects = await projectsTask.ConfigureAwait(false);
            var aliases = await aliasesTask.ConfigureAwait(false);

            lock (_gate)
            {
                if (_generation != gen || !Equals(_owner, owner)) return;
                _projectsByName.Clear();
                foreach (var p in projects)
                {
                    if (!string.IsNullOrWhiteSpace(p.Id) && !string.IsNullOrWhiteSpace(p.Name))
                    {
                        _projectsByName[p.Name.Trim()] = p;
                    }
                }
                _aliases.Clear();
                foreach (var kv in aliases)
                {
                    if (!string.IsNullOrWhiteSpace(kv.Key) && !string.IsNullOrWhiteSpace(kv.Value))
                    {
                        _aliases[kv.Key.Trim()] = kv.Value.Trim();
                    }
                }
                _catalogFetchedUtc = _clock();
                RebuildResolverLocked();
            }
        }

        /// <summary>
        /// Ensures a project exists for <paramref name="repoName"/> under <paramref name="owner"/>.
        /// Deduplicates concurrent callers for the same repo, respects the retry delay after failures,
        /// and discards results if the active owner changed while the request was in flight.
        /// </summary>
        public Task<ProjectRef?> EnsureProjectAsync(
            OwnerKey owner,
            string repoName,
            Func<string, CancellationToken, Task<ProjectRef?>> ensureRemote,
            CancellationToken ct = default)
        {
            var key = (repoName ?? string.Empty).Trim();
            if (key.Length == 0) return Task.FromResult<ProjectRef?>(null);

            long gen;
            TaskCompletionSource<ProjectRef?> tcs;
            lock (_gate)
            {
                if (!Equals(_owner, owner)) return Task.FromResult<ProjectRef?>(null);
                if (_projectsByName.TryGetValue(key, out var cached)) return Task.FromResult<ProjectRef?>(cached);
                if (_inFlight.TryGetValue(key, out var existingTask)) return existingTask;

                var now = _clock();
                if (_failedAttempts.TryGetValue(key, out var lastFail) && (now - lastFail) < _retryDelay)
                {
                    return Task.FromResult<ProjectRef?>(null);
                }

                gen = _generation;
                tcs = new TaskCompletionSource<ProjectRef?>(TaskCreationOptions.RunContinuationsAsynchronously);
                _inFlight[key] = tcs.Task;
            }

            _ = RunEnsureAsync(owner, gen, key, ensureRemote, tcs, ct);
            return tcs.Task;
        }

        private async Task RunEnsureAsync(
            OwnerKey owner,
            long gen,
            string key,
            Func<string, CancellationToken, Task<ProjectRef?>> ensureRemote,
            TaskCompletionSource<ProjectRef?> tcs,
            CancellationToken ct)
        {
            try
            {
                var project = await ensureRemote(key, ct).ConfigureAwait(false);
                ProjectRef? accepted = null;
                lock (_gate)
                {
                    if (_generation == gen && Equals(_owner, owner))
                    {
                        if (project != null && !string.IsNullOrWhiteSpace(project.Id) && !string.IsNullOrWhiteSpace(project.Name))
                        {
                            _projectsByName[key] = project;
                            _projectsByName[project.Name.Trim()] = project;
                            _failedAttempts.Remove(key);
                            RebuildResolverLocked();
                            accepted = project;
                        }
                        else
                        {
                            _failedAttempts[key] = _clock();
                        }
                    }
                }
                tcs.TrySetResult(accepted);
            }
            catch (DeviceAuthException auth)
            {
                tcs.TrySetException(auth);
            }
            catch
            {
                lock (_gate)
                {
                    if (_generation == gen && Equals(_owner, owner))
                    {
                        _failedAttempts[key] = _clock();
                    }
                }
                tcs.TrySetResult(null);
            }
            finally
            {
                lock (_gate)
                {
                    if (_generation == gen)
                    {
                        _inFlight.Remove(key);
                    }
                }
            }
        }

        private void ClearLocked()
        {
            _generation++;
            _catalogFetchedUtc = DateTimeOffset.MinValue;
            _projectsByName.Clear();
            _aliases.Clear();
            _failedAttempts.Clear();
            _inFlight.Clear();
            RebuildResolverLocked();
        }

        private void RebuildResolverLocked()
        {
            var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            var list = new List<(string Id, string Name)>();
            foreach (var p in _projectsByName.Values)
            {
                if (seen.Add(p.Id)) list.Add((p.Id, p.Name));
            }
            _resolver = new ProjectResolver(serverAliases: _aliases, projects: list);
        }
    }
}
