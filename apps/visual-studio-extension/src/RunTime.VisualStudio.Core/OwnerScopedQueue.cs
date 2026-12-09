using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;

namespace RunTime.VisualStudio.Core
{
    public sealed class BatchSendResult
    {
        public HashSet<string> Acked { get; } = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        public List<ActivityEvent> Rejected { get; } = new List<ActivityEvent>();
        public Exception? Error { get; set; }
    }

    public sealed class QueueBucketState
    {
        public List<ActivityEvent> Events { get; set; } = new List<ActivityEvent>();
        public List<string> Tombstones { get; set; } = new List<string>();
    }

    /// <summary>
    /// Durable, process-safe offline queue partitioned by (supabaseUrl, teamId, ownerUserId).
    /// Multiple Visual Studio (devenv.exe) instances coordinate via a named OS Mutex and atomic file swap.
    /// </summary>
    public sealed class OwnerScopedQueue
    {
        private readonly string _storageDir;
        private readonly JsonSerializerOptions _jsonOptions = new JsonSerializerOptions
        {
            WriteIndented = false,
            PropertyNameCaseInsensitive = true,
        };

        public OwnerScopedQueue(string storageDir)
        {
            _storageDir = storageDir;
            Directory.CreateDirectory(_storageDir);
        }

        public void Enqueue(OwnerKey owner, ActivityEvent ev)
        {
            WithOwnerLock(owner, () =>
            {
                var state = ReadBucketUnlocked(owner);
                var tombstones = new HashSet<string>(state.Tombstones, StringComparer.OrdinalIgnoreCase);
                state.Events = MergeById(state.Events, new[] { ev }, tombstones);
                WriteBucketUnlocked(owner, state);
            });
        }

        public List<ActivityEvent> Peek(OwnerKey owner, int maxCount = ProtocolConstants.DefaultBatchSize)
        {
            List<ActivityEvent> result = new List<ActivityEvent>();
            WithOwnerLock(owner, () =>
            {
                var state = ReadBucketUnlocked(owner);
                result = state.Events.Take(Math.Min(maxCount, ProtocolConstants.IngestBatchMax)).ToList();
            });
            return result;
        }

        public int Depth(OwnerKey owner)
        {
            int count = 0;
            WithOwnerLock(owner, () => count = ReadBucketUnlocked(owner).Events.Count);
            return count;
        }

        public void CommitResults(OwnerKey owner, IEnumerable<string> ackedIds, IEnumerable<string> rejectedIds)
        {
            WithOwnerLock(owner, () =>
            {
                var state = ReadBucketUnlocked(owner);
                var updatedTombstones = AddTombstones(state.Tombstones, ackedIds.Concat(rejectedIds));
                var tombstoneSet = new HashSet<string>(updatedTombstones, StringComparer.OrdinalIgnoreCase);
                state.Tombstones = updatedTombstones;
                state.Events = MergeById(state.Events, Array.Empty<ActivityEvent>(), tombstoneSet);
                WriteBucketUnlocked(owner, state);
            });
        }

        public static List<ActivityEvent> MergeById(
            IEnumerable<ActivityEvent> a,
            IEnumerable<ActivityEvent> b,
            HashSet<string> tombstones)
        {
            var map = new Dictionary<string, ActivityEvent>(StringComparer.OrdinalIgnoreCase);
            foreach (var ev in a.Concat(b))
            {
                if (tombstones.Contains(ev.Id)) continue;
                map[ev.Id] = ev;
            }
            return map.Values
                .OrderBy(e => e.OccurredAt, StringComparer.Ordinal)
                .ThenBy(e => e.Id, StringComparer.OrdinalIgnoreCase)
                .ToList();
        }

        public static List<string> AddTombstones(IEnumerable<string> existing, IEnumerable<string> added)
        {
            var ordered = new List<string>();
            var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            foreach (var id in existing.Concat(added))
            {
                if (seen.Add(id)) ordered.Add(id);
            }
            if (ordered.Count > ProtocolConstants.TombstoneLimit)
            {
                return ordered.Skip(ordered.Count - ProtocolConstants.TombstoneLimit).ToList();
            }
            return ordered;
        }

        public static async Task<BatchSendResult> SendBatchWithIsolationAsync(
            IReadOnlyList<ActivityEvent> batch,
            Func<IReadOnlyList<ActivityEvent>, Task<IReadOnlyList<string>>> sendAsync,
            Func<Exception, bool> isPermanentRejection)
        {
            var result = new BatchSendResult();

            async Task VisitAsync(IReadOnlyList<ActivityEvent> items)
            {
                if (result.Error != null || items.Count == 0) return;
                try
                {
                    var acked = await sendAsync(items).ConfigureAwait(false);
                    foreach (var id in acked) result.Acked.Add(id);
                }
                catch (Exception ex)
                {
                    if (!isPermanentRejection(ex))
                    {
                        result.Error = ex;
                        return;
                    }
                    if (items.Count == 1)
                    {
                        result.Rejected.Add(items[0]);
                        return;
                    }
                    int mid = (items.Count + 1) / 2;
                    await VisitAsync(items.Take(mid).ToList()).ConfigureAwait(false);
                    await VisitAsync(items.Skip(mid).ToList()).ConfigureAwait(false);
                }
            }

            await VisitAsync(batch).ConfigureAwait(false);
            return result;
        }

        private string BucketPath(OwnerKey owner) =>
            Path.Combine(_storageDir, $"queue-{owner.StorageHash()}.json");

        private void WithOwnerLock(OwnerKey owner, Action action)
        {
            var mutexName = $"Local\\RunTimeVSQueue_{owner.StorageHash().Substring(0, 24)}";
            using var mutex = new Mutex(false, mutexName);
            bool acquired = false;
            try
            {
                try
                {
                    acquired = mutex.WaitOne(TimeSpan.FromSeconds(10));
                }
                catch (AbandonedMutexException)
                {
                    acquired = true;
                }
                action();
            }
            finally
            {
                if (acquired) mutex.ReleaseMutex();
            }
        }

        private QueueBucketState ReadBucketUnlocked(OwnerKey owner)
        {
            var path = BucketPath(owner);
            if (!File.Exists(path)) return new QueueBucketState();
            try
            {
                var json = File.ReadAllText(path);
                return JsonSerializer.Deserialize<QueueBucketState>(json, _jsonOptions) ?? new QueueBucketState();
            }
            catch
            {
                return new QueueBucketState();
            }
        }

        private void WriteBucketUnlocked(OwnerKey owner, QueueBucketState state)
        {
            var path = BucketPath(owner);
            var tmp = path + ".tmp." + Guid.NewGuid().ToString("N");
            var json = JsonSerializer.Serialize(state, _jsonOptions);
            File.WriteAllText(tmp, json);
            if (File.Exists(path))
            {
                File.Replace(tmp, path, null);
            }
            else
            {
                File.Move(tmp, path);
            }
        }
    }
}
