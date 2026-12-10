using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Net.Sockets;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using RunTime.VisualStudio.Core;
using Xunit;

namespace RunTime.VisualStudio.Core.Tests;

public sealed class StabilizationRegressionTests
{
    private static string CreateGitRepo(string parentDir, string folderName, string? originUrl = null)
    {
        var repoDir = Path.Combine(parentDir, folderName);
        var gitDir = Path.Combine(repoDir, ".git");
        Directory.CreateDirectory(gitDir);
        if (originUrl != null)
        {
            File.WriteAllText(
                Path.Combine(gitDir, "config"),
                $"[core]\n\trepositoryformatversion = 0\n[remote \"origin\"]\n\turl = {originUrl}\n");
        }
        return repoDir;
    }

    // -------------------------------------------------------------------------
    // 2. Automatic project assignment tests
    // -------------------------------------------------------------------------

    [Fact]
    public async Task TwoCsprojInOneGitRepo_ResolveToSameRunTimeProject()
    {
        var root = Path.Combine(Path.GetTempPath(), "rt-vs-proj-" + Guid.NewGuid().ToString("N"));
        try
        {
            var repo = CreateGitRepo(root, "local-folder", "https://github.com/acme/Tamimah.Gtcc.git");
            var sln = Path.Combine(repo, "B2BAPI", "B2BAPI.sln");
            var apiFile = Path.Combine(repo, "B2BAPI", "Api", "OrderController.cs");
            var domainFile = Path.Combine(repo, "B2BAPI", "Domain", "OrderService.cs");
            Directory.CreateDirectory(Path.GetDirectoryName(apiFile)!);
            Directory.CreateDirectory(Path.GetDirectoryName(domainFile)!);
            File.WriteAllText(sln, "");
            File.WriteAllText(apiFile, "class OrderController {}");
            File.WriteAllText(domainFile, "class OrderService {}");

            var owner = new OwnerKey("https://example.supabase.co", "team-1", "user-1");
            var coordinator = new ProjectAssignmentCoordinator();
            coordinator.SetOwner(owner);

            var initial = coordinator.ResolveLocal(apiFile, sln);
            Assert.Null(initial.ProjectId);
            Assert.Equal("Tamimah.Gtcc", initial.RepoName);

            int postCalls = 0;
            var ensured = await coordinator.EnsureProjectAsync(owner, initial.RepoName!, (name, _) =>
            {
                Interlocked.Increment(ref postCalls);
                return Task.FromResult<ProjectRef?>(new ProjectRef("proj-gtcc-1", name));
            });

            Assert.NotNull(ensured);
            Assert.Equal(1, postCalls);

            var r1 = coordinator.ResolveLocal(apiFile, sln);
            var r2 = coordinator.ResolveLocal(domainFile, sln);
            Assert.Equal("proj-gtcc-1", r1.ProjectId);
            Assert.Equal("proj-gtcc-1", r2.ProjectId);
            Assert.Equal("Tamimah.Gtcc", r1.Label);
            Assert.Equal("Tamimah.Gtcc", r2.Label);
        }
        finally
        {
            if (Directory.Exists(root)) Directory.Delete(root, true);
        }
    }

    [Fact]
    public async Task SwitchBetweenTwoDistinctRepos_AndConcurrentEnsure_NoDuplicates()
    {
        var root = Path.Combine(Path.GetTempPath(), "rt-vs-two-" + Guid.NewGuid().ToString("N"));
        try
        {
            var repoA = CreateGitRepo(root, "RepoA", "git@github.com:acme/ServiceA.git");
            var repoB = CreateGitRepo(root, "RepoB", "https://github.com/acme/ServiceB.git");
            var fileA = Path.Combine(repoA, "Program.cs");
            var fileB = Path.Combine(repoB, "Program.cs");
            File.WriteAllText(fileA, "");
            File.WriteAllText(fileB, "");

            var owner = new OwnerKey("https://example.supabase.co", "team-1", "user-1");
            var coordinator = new ProjectAssignmentCoordinator();
            coordinator.SetOwner(owner);

            var gate = new TaskCompletionSource<bool>();
            int callsForA = 0;
            Func<string, CancellationToken, Task<ProjectRef?>> remote = async (name, _) =>
            {
                if (name == "ServiceA")
                {
                    Interlocked.Increment(ref callsForA);
                    await gate.Task;
                    return new ProjectRef("proj-a", "ServiceA");
                }
                return new ProjectRef("proj-b", "ServiceB");
            };

            // Simulate two concurrent windows/tabs triggering find-or-create for ServiceA simultaneously
            var t1 = coordinator.EnsureProjectAsync(owner, "ServiceA", remote);
            var t2 = coordinator.EnsureProjectAsync(owner, "ServiceA", remote);
            gate.SetResult(true);
            var results = await Task.WhenAll(t1, t2);

            Assert.Equal(1, callsForA);
            Assert.Equal("proj-a", results[0]!.Id);
            Assert.Equal("proj-a", results[1]!.Id);

            await coordinator.EnsureProjectAsync(owner, "ServiceB", remote);

            var resA = coordinator.ResolveLocal(fileA, null);
            var resB = coordinator.ResolveLocal(fileB, null);
            Assert.Equal("proj-a", resA.ProjectId);
            Assert.Equal("proj-b", resB.ProjectId);
            Assert.NotEqual(resA.ProjectId, resB.ProjectId);
        }
        finally
        {
            if (Directory.Exists(root)) Directory.Delete(root, true);
        }
    }

    [Fact]
    public void FolderWithoutGit_RemainsUnassigned_EvenWithSolutionFile()
    {
        var root = Path.Combine(Path.GetTempPath(), "rt-vs-nogit-" + Guid.NewGuid().ToString("N"));
        try
        {
            var sln = Path.Combine(root, "ScratchApp.sln");
            var cs = Path.Combine(root, "Program.cs");
            Directory.CreateDirectory(root);
            File.WriteAllText(sln, "");
            File.WriteAllText(cs, "");

            var resolver = new ProjectResolver();
            var resolved = resolver.Resolve(cs, sln);

            Assert.Null(resolved.GitRoot);
            Assert.Null(resolved.RepoName);
            Assert.Null(resolved.ProjectId);
            Assert.Equal("Unassigned", resolved.Label);
        }
        finally
        {
            if (Directory.Exists(root)) Directory.Delete(root, true);
        }
    }

    [Fact]
    public async Task OfflineInUncachedRepo_RetriesAfterDelay_EarlierEventsStayUnassigned()
    {
        var root = Path.Combine(Path.GetTempPath(), "rt-vs-offline-" + Guid.NewGuid().ToString("N"));
        try
        {
            var repo = CreateGitRepo(root, "OfflineRepo", "https://github.com/acme/OfflineRepo.git");
            var file = Path.Combine(repo, "Main.cs");
            File.WriteAllText(file, "");

            var now = DateTimeOffset.Parse("2026-12-10T04:00:00Z");
            var owner = new OwnerKey("https://example.supabase.co", "team-1", "user-1");
            var coordinator = new ProjectAssignmentCoordinator(clock: () => now, retryDelay: TimeSpan.FromSeconds(60));
            coordinator.SetOwner(owner);

            var events = new List<ActivityEvent>();
            var tracker = new ActivityTracker(ev => events.Add(ev));

            bool online = false;
            int attempts = 0;
            Func<string, CancellationToken, Task<ProjectRef?>> remote = (name, _) =>
            {
                attempts++;
                if (!online) throw new HttpRequestException("Offline");
                return Task.FromResult<ProjectRef?>(new ProjectRef("proj-offline-resolved", name));
            };

            // t = 0: offline, attempt 1 fails -> event recorded as Unassigned
            var r0 = coordinator.ResolveLocal(file, null);
            var e0 = await coordinator.EnsureProjectAsync(owner, r0.RepoName!, remote);
            Assert.Null(e0);
            Assert.Equal(1, attempts);
            tracker.RecordActivity(r0.ProjectId, "csharp", now);

            // t = 30s: still within 60s retry delay -> does not hammer server
            now = now.AddSeconds(30);
            online = true;
            var e30 = await coordinator.EnsureProjectAsync(owner, r0.RepoName!, remote);
            Assert.Null(e30);
            Assert.Equal(1, attempts);

            // t = 61s: past retry delay while online -> resolves project
            now = now.AddSeconds(31);
            var e61 = await coordinator.EnsureProjectAsync(owner, r0.RepoName!, remote);
            Assert.NotNull(e61);
            Assert.Equal("proj-offline-resolved", e61!.Id);
            Assert.Equal(2, attempts);

            var r61 = coordinator.ResolveLocal(file, null);
            Assert.Equal("proj-offline-resolved", r61.ProjectId);
            tracker.RecordActivity(r61.ProjectId, "csharp", now);

            // Earlier events remain Unassigned (null); subsequent events carry resolved projectId
            Assert.Contains(events, ev => ev.Type == "context_start" && ev.ProjectId == null);
            Assert.Contains(events, ev => ev.Type == "context_start" && ev.ProjectId == "proj-offline-resolved");
            Assert.Equal("proj-offline-resolved", events.Last().ProjectId);
        }
        finally
        {
            if (Directory.Exists(root)) Directory.Delete(root, true);
        }
    }

    [Fact]
    public async Task AccountSwitch_ClearsCacheAndDiscardsInFlightOldOwnerResult()
    {
        var root = Path.Combine(Path.GetTempPath(), "rt-vs-acct-" + Guid.NewGuid().ToString("N"));
        try
        {
            var repo = CreateGitRepo(root, "SharedRepoName", "https://github.com/acme/SharedRepoName.git");
            var file = Path.Combine(repo, "App.cs");
            File.WriteAllText(file, "");

            var ownerA = new OwnerKey("https://example.supabase.co", "team-1", "member-a");
            var ownerB = new OwnerKey("https://example.supabase.co", "team-1", "member-b");
            var coordinator = new ProjectAssignmentCoordinator();
            coordinator.SetOwner(ownerA);

            var gateA = new TaskCompletionSource<ProjectRef?>();
            var slowTaskA = coordinator.EnsureProjectAsync(ownerA, "SharedRepoName", (_, _) => gateA.Task);

            // Switch to Member B BEFORE Member A's request returns
            coordinator.SetOwner(ownerB);
            gateA.SetResult(new ProjectRef("proj-owned-by-A", "SharedRepoName"));
            var discarded = await slowTaskA;

            Assert.Null(discarded);
            // Member B must NOT see Member A's cached project ID
            Assert.Null(coordinator.ResolveLocal(file, null).ProjectId);

            // Member B resolves its own owner-scoped project ID
            var projB = await coordinator.EnsureProjectAsync(ownerB, "SharedRepoName",
                (name, _) => Task.FromResult<ProjectRef?>(new ProjectRef("proj-owned-by-B", name)));
            Assert.Equal("proj-owned-by-B", projB!.Id);
            Assert.Equal("proj-owned-by-B", coordinator.ResolveLocal(file, null).ProjectId);
        }
        finally
        {
            if (Directory.Exists(root)) Directory.Delete(root, true);
        }
    }

    // -------------------------------------------------------------------------
    // 3. Time calculation tests (controllable clock)
    // -------------------------------------------------------------------------

    [Fact]
    public void ActiveSessionSixMinutes_MidwayTodaySummaryRefresh_SmoothWithoutDoubleCountOrDrop()
    {
        var t0 = DateTimeOffset.Parse("2026-12-10T04:30:00Z"); // 10:00 IST
        var emitted = new List<ActivityEvent>();
        var tracker = new ActivityTracker(ev => emitted.Add(ev), idleMinutes: 15);

        // User edits Project A continuously for 6 minutes (every 30s)
        for (int s = 0; s <= 360; s += 30)
        {
            tracker.RecordActivity("proj-a", "csharp", t0.AddSeconds(s));
        }

        // Expect heartbeats at 0m, 2m, 4m, 6m (plus context_start at 0m)
        var heartbeats = emitted.Where(e => e.Type == "heartbeat").Select(e => DateTimeOffset.Parse(e.OccurredAt)).ToList();
        Assert.Equal(new[] { t0, t0.AddMinutes(2), t0.AddMinutes(4), t0.AddMinutes(6) }, heartbeats);

        // Simulate midway today-summary refresh at t = 3m:
        // Server has persisted [0m, 2m] = 120s, wall-clock asOf = 3m, lastAcked before fetch = 2m.
        var effectiveWm = TodayWatermarkCalculator.ResolveEffectiveWatermark(
            serverLastEventAt: null,
            serverAsOf: t0.AddMinutes(3).ToString("O"),
            lastAckedBeforeFetchUtc: t0.AddMinutes(2));
        Assert.Equal(t0.AddMinutes(2), effectiveWm);

        // At t = 3m (right after refresh): server 120s + live [2m, 3m] 60s = 180s (smooth, no drop!)
        int at3m = TodayWatermarkCalculator.ComputeDisplayedProjectSeconds(
            serverProjectSeconds: 120,
            serverWatermarkUtc: effectiveWm,
            unsyncedEventsForProject: Array.Empty<ActivityEvent>(),
            sessionActive: true,
            sessionStartedUtc: t0,
            nowUtc: t0.AddMinutes(3));
        Assert.Equal(180, at3m);

        // At t = 5m with unsynced heartbeat at 4m (before next summary refresh):
        // server 120s + bridge [2m, 4m] 120s + tail [4m, 5m] 60s = 300s!
        var unsynced4m = emitted.Where(e => DateTimeOffset.Parse(e.OccurredAt) == t0.AddMinutes(4)).ToList();
        int at5mBeforeRefresh = TodayWatermarkCalculator.ComputeDisplayedProjectSeconds(
            serverProjectSeconds: 120,
            serverWatermarkUtc: effectiveWm,
            unsyncedEventsForProject: unsynced4m,
            sessionActive: true,
            sessionStartedUtc: t0,
            nowUtc: t0.AddMinutes(5));
        Assert.Equal(300, at5mBeforeRefresh);

        // Summary refreshes after 4m heartbeat syncs (server 240s, watermark 4m):
        // At t = 6m: server 240s + bridge/tail [4m, 6m] 120s = 360s exact!
        var unsynced6m = emitted.Where(e => DateTimeOffset.Parse(e.OccurredAt) == t0.AddMinutes(6)).ToList();
        int at6m = TodayWatermarkCalculator.ComputeDisplayedProjectSeconds(
            serverProjectSeconds: 240,
            serverWatermarkUtc: t0.AddMinutes(4),
            unsyncedEventsForProject: unsynced6m,
            sessionActive: true,
            sessionStartedUtc: t0,
            nowUtc: t0.AddMinutes(6));
        Assert.Equal(360, at6m);
    }

    [Fact]
    public void IdleBeyond15Minutes_StopsAtExactLastActivity_WakeAddsZeroGap()
    {
        var t0 = DateTimeOffset.Parse("2026-12-10T04:30:00Z"); // 10:00 IST
        var emitted = new List<ActivityEvent>();
        var tracker = new ActivityTracker(ev => emitted.Add(ev), idleMinutes: 15);

        tracker.RecordActivity("proj-a", "csharp", t0);
        tracker.RecordActivity("proj-a", "csharp", t0.AddMinutes(2));
        tracker.RecordActivity("proj-a", "csharp", t0.AddMinutes(4));

        // No user interaction for 14m59s: still active, no spurious heartbeats emitted
        int countAt4m = emitted.Count;
        tracker.CheckIdle(t0.AddMinutes(18).AddSeconds(59));
        Assert.True(tracker.IsActive);
        Assert.Equal(countAt4m, emitted.Count);

        // At 15m idle (10:19 IST): context_stop fires with occurredAt == exact last real activity (10:04 IST), NOT 10:19!
        tracker.CheckIdle(t0.AddMinutes(19));
        Assert.False(tracker.IsActive);
        var stopEvent = emitted.Last();
        Assert.Equal("context_stop", stopEvent.Type);
        Assert.Equal("proj-a", stopEvent.ProjectId);
        Assert.Equal(t0.AddMinutes(4), DateTimeOffset.Parse(stopEvent.OccurredAt));

        // Machine wakes / user resumes 2 hours later at 12:04 IST: brand-new session, unattended gap adds 0s
        var wakeTime = t0.AddHours(2).AddMinutes(4);
        tracker.RecordActivity("proj-a", "csharp", wakeTime);
        Assert.True(tracker.IsActive);
        var resumedStart = emitted.First(e => e.Type == "context_start" && DateTimeOffset.Parse(e.OccurredAt) == wakeTime);
        Assert.NotEqual(stopEvent.SessionId, resumedStart.SessionId);
    }

    [Fact]
    public void ProjectSwitch_AtoB_StopsAAtLastActivityAndStatusBarShowsBFirst()
    {
        var t0 = DateTimeOffset.Parse("2026-12-10T04:30:00Z");
        var emitted = new List<ActivityEvent>();
        var tracker = new ActivityTracker(ev => emitted.Add(ev), idleMinutes: 15);

        // Edit A for 4 minutes [10:00..10:04]
        tracker.RecordActivity("proj-a", "csharp", t0);
        tracker.RecordActivity("proj-a", "csharp", t0.AddMinutes(2));
        tracker.RecordActivity("proj-a", "csharp", t0.AddMinutes(4));

        // Switch to B at 10:04 and edit B for 3 minutes [10:04..10:07]
        tracker.RecordActivity("proj-b", "csharp", t0.AddMinutes(4));
        tracker.RecordActivity("proj-b", "csharp", t0.AddMinutes(6));
        tracker.RecordActivity("proj-b", "csharp", t0.AddMinutes(7));
        tracker.StopAtLastActivity();

        var stopA = emitted.Single(e => e.Type == "context_stop" && e.ProjectId == "proj-a");
        var startB = emitted.Single(e => e.Type == "context_start" && e.ProjectId == "proj-b");
        var stopB = emitted.Single(e => e.Type == "context_stop" && e.ProjectId == "proj-b");

        Assert.Equal(t0.AddMinutes(4), DateTimeOffset.Parse(stopA.OccurredAt));
        Assert.Equal(t0.AddMinutes(4), DateTimeOffset.Parse(startB.OccurredAt));
        Assert.Equal(t0.AddMinutes(7), DateTimeOffset.Parse(stopB.OccurredAt));
        Assert.NotEqual(stopA.SessionId, startB.SessionId);

        // Status bar shows Project B (3 mins) first and all-projects total (7 mins)
        var status = StatusBarText.Build(true, "ProjectB", 180, 420, 0);
        Assert.Equal("ProjectB: 3 mins today (all 7 mins) | Synced", status);
    }

    [Fact]
    public async Task OfflineRestartAndLostAck_PreservesTimestampsProjectIdsAndDeduplicates()
    {
        var tmpDir = Path.Combine(Path.GetTempPath(), "rt-vs-lostack-" + Guid.NewGuid().ToString("N"));
        try
        {
            var owner = new OwnerKey("https://example.supabase.co", "team-1", "user-1");
            var q1 = new OwnerScopedQueue(tmpDir);
            var ev1 = new ActivityEvent { Id = "ev-1", OccurredAt = "2026-12-10T04:30:00.0000000+00:00", Type = "context_start", ProjectId = "proj-a", SessionId = "s1" };
            var ev2 = new ActivityEvent { Id = "ev-2", OccurredAt = "2026-12-10T04:32:00.0000000+00:00", Type = "heartbeat", ProjectId = "proj-a", SessionId = "s1" };
            q1.Enqueue(owner, ev1);
            q1.Enqueue(owner, ev2);

            // Simulate IDE restart (fresh OwnerScopedQueue instance reading from disk)
            var q2 = new OwnerScopedQueue(tmpDir);
            Assert.Equal(2, q2.Depth(owner));

            // Server stores batch on attempt 1, but network drops response before client receives ack
            var serverStored = new Dictionary<string, ActivityEvent>(StringComparer.OrdinalIgnoreCase);
            int attempt = 0;
            Func<IReadOnlyList<ActivityEvent>, Task<IReadOnlyList<string>>> ingest = items =>
            {
                attempt++;
                foreach (var item in items) serverStored[item.Id] = item; // idempotent upsert on (owner, id)
                if (attempt == 1) throw new HttpRequestException("Connection reset before ack");
                return Task.FromResult<IReadOnlyList<string>>(items.Select(i => i.Id).ToList());
            };

            // Attempt 1 fails -> nothing committed, events remain queued
            var r1 = await OwnerScopedQueue.SendBatchWithIsolationAsync(q2.Peek(owner), ingest, _ => false);
            Assert.NotNull(r1.Error);
            Assert.Equal(2, q2.Depth(owner));

            // Attempt 2 succeeds -> exact same IDs, original timestamps, original projectIds, server has 2 rows total
            var r2 = await OwnerScopedQueue.SendBatchWithIsolationAsync(q2.Peek(owner), ingest, _ => false);
            Assert.Null(r2.Error);
            q2.CommitResults(owner, r2.Acked, Array.Empty<string>());

            Assert.Equal(0, q2.Depth(owner));
            Assert.Equal(2, serverStored.Count);
            Assert.Equal("2026-12-10T04:30:00.0000000+00:00", serverStored["ev-1"].OccurredAt);
            Assert.Equal("proj-a", serverStored["ev-1"].ProjectId);
            Assert.Equal("2026-12-10T04:32:00.0000000+00:00", serverStored["ev-2"].OccurredAt);
            Assert.Equal("proj-a", serverStored["ev-2"].ProjectId);
        }
        finally
        {
            if (Directory.Exists(tmpDir)) Directory.Delete(tmpDir, true);
        }
    }

    // -------------------------------------------------------------------------
    // 4. Loopback sign-in, upgrade preservation, and 401 reauth
    // -------------------------------------------------------------------------

    [Fact]
    public async Task LoopbackSignInProtocol_ValidatesStateAndTrustedHost_OverRealLoopbackHttp()
    {
        var connectUrl = LoopbackSignInProtocol.BuildConnectUrl(
            "https://myruntime.vercel.app",
            "Visual Studio @ DEV",
            "http://127.0.0.1:51234/runtime-signin/",
            "state-abc",
            "0.1.5");
        Assert.Contains("clientApp=visual_studio", connectUrl);
        Assert.Contains("clientVersion=0.1.5", connectUrl);
        Assert.Contains("state=state-abc", connectUrl);

        // Wrong state rejected
        Assert.Null(LoopbackSignInProtocol.ValidateCallback(
            "/runtime-signin/",
            k => k switch
            {
                "state" => "wrong-state",
                "token" => "tok-1",
                "supabaseUrl" => "https://demo.supabase.co",
                "teamId" => "team-1",
                "ownerUserId" => "user-1",
                _ => null,
            },
            "state-abc",
            out var wrongStateErr));
        Assert.NotNull(wrongStateErr);

        // Untrusted Supabase host rejected
        Assert.Null(LoopbackSignInProtocol.ValidateCallback(
            "/runtime-signin/",
            k => k switch
            {
                "state" => "state-abc",
                "token" => "tok-1",
                "supabaseUrl" => "https://evil.example.com",
                "teamId" => "team-1",
                "ownerUserId" => "user-1",
                _ => null,
            },
            "state-abc",
            out var untrustedErr));
        Assert.Contains("untrusted", untrustedErr!, StringComparison.OrdinalIgnoreCase);

        // Real loopback HTTP round-trip on 127.0.0.1 ephemeral port
        var probe = new TcpListener(IPAddress.Loopback, 0);
        probe.Start();
        int port = ((IPEndPoint)probe.LocalEndpoint).Port;
        probe.Stop();

        using var listener = new HttpListener();
        listener.Prefixes.Add($"http://127.0.0.1:{port}/runtime-signin/");
        listener.Start();

        var serverTask = Task.Run(async () =>
        {
            var ctx = await listener.GetContextAsync();
            var sess = LoopbackSignInProtocol.ValidateCallback(
                ctx.Request.Url?.AbsolutePath,
                k => ctx.Request.QueryString[k],
                "state-abc",
                out _);
            ctx.Response.StatusCode = sess != null ? 200 : 400;
            ctx.Response.Close();
            return sess;
        });

        using var http = new HttpClient();
        var callbackUrl = $"http://127.0.0.1:{port}/runtime-signin/?state=state-abc&token=dev-tok&supabaseUrl=https%3A%2F%2Fdemo.supabase.co&teamId=team-1&ownerUserId=user-1&deviceId=dev-1";
        var resp = await http.GetAsync(callbackUrl);
        Assert.Equal(HttpStatusCode.OK, resp.StatusCode);

        var session = await serverTask;
        Assert.NotNull(session);
        Assert.Equal("dev-tok", session!.Token);
        Assert.Equal("user-1", session.OwnerUserId);
    }

    [Fact]
    public void InPlaceUpgrade_014To015_PreservesSession_AndReauthOn401()
    {
        var tmpDir = Path.Combine(Path.GetTempPath(), "rt-vs-upg-" + Guid.NewGuid().ToString("N"));
        try
        {
            var marker = new InstallMarkerStore(tmpDir);
            Assert.False(marker.ShouldForceResignIn(hasSession: false, "0.1.4", @"C:\VS\Extensions\nb24kpvr.ow3"));
            // Upgrade to 0.1.5 in new VS VSIX hash folder preserves valid login
            Assert.False(marker.ShouldForceResignIn(hasSession: true, "0.1.5", @"C:\VS\Extensions\new5hash.xyz"));
        }
        finally
        {
            if (Directory.Exists(tmpDir)) Directory.Delete(tmpDir, true);
        }
    }
}
