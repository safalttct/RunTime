using System.Net;
using System.Text.Json;
using RunTime.VisualStudio.Core;
using Xunit;

namespace RunTime.VisualStudio.Core.Tests;

public sealed class SharedFixturesTests
{
    private static string FixturePath(string name)
    {
        var dir = AppContext.BaseDirectory;
        while (!string.IsNullOrEmpty(dir))
        {
            var candidate = Path.Combine(dir, "packages", "tracking-core", "fixtures", name);
            if (File.Exists(candidate)) return candidate;
            dir = Directory.GetParent(dir)?.FullName;
        }
        throw new FileNotFoundException($"Shared fixture not found: {name}");
    }

    [Fact]
    public void WireEventsFixture_TrustRulesMatch()
    {
        using var doc = JsonDocument.Parse(File.ReadAllText(FixturePath("wire-events.json")));
        foreach (var url in doc.RootElement.GetProperty("trustedSupabaseUrls").EnumerateArray())
        {
            Assert.True(TrustRules.IsTrustedSupabaseUrl(url.GetString()));
        }
        foreach (var url in doc.RootElement.GetProperty("untrustedSupabaseUrls").EnumerateArray())
        {
            Assert.False(TrustRules.IsTrustedSupabaseUrl(url.GetString()));
        }
    }

    [Fact]
    public async Task QueueIsolationFixture_IsolatesPoisonEvent()
    {
        using var doc = JsonDocument.Parse(File.ReadAllText(FixturePath("queue-isolation.json")));
        var poisonId = doc.RootElement.GetProperty("poisonId").GetString()!;
        var batch = doc.RootElement.GetProperty("batch").EnumerateArray()
            .Select(e => new ActivityEvent
            {
                Id = e.GetProperty("id").GetString()!,
                OccurredAt = e.GetProperty("occurredAt").GetString()!,
            })
            .ToList();

        var result = await OwnerScopedQueue.SendBatchWithIsolationAsync(
            batch,
            items =>
            {
                if (items.Any(i => i.Id == poisonId))
                    throw new IngestHttpException(HttpStatusCode.BadRequest, "Invalid event");
                return Task.FromResult<IReadOnlyList<string>>(items.Select(i => i.Id).ToList());
            },
            ex => ex is IngestHttpException http && http.IsPermanentRejection);

        var expectedAcked = doc.RootElement.GetProperty("expectedAckedIds").EnumerateArray()
            .Select(x => x.GetString()!).OrderBy(x => x).ToList();
        var expectedRejected = doc.RootElement.GetProperty("expectedRejectedIds").EnumerateArray()
            .Select(x => x.GetString()!).ToList();

        Assert.Null(result.Error);
        Assert.Equal(expectedAcked, result.Acked.OrderBy(x => x).ToList());
        Assert.Equal(expectedRejected, result.Rejected.Select(r => r.Id).ToList());
    }

    [Fact]
    public void OwnerScopingFixture_AT3_IsolatesAccountsAndResumesOnRepair()
    {
        using var doc = JsonDocument.Parse(File.ReadAllText(FixturePath("owner-scoping.json")));
        var ownerAEl = doc.RootElement.GetProperty("ownerA");
        var ownerBEl = doc.RootElement.GetProperty("ownerB");
        var ownerA = new OwnerKey(ownerAEl.GetProperty("supabaseUrl").GetString()!, ownerAEl.GetProperty("teamId").GetString()!, ownerAEl.GetProperty("ownerUserId").GetString()!);
        var ownerB = new OwnerKey(ownerBEl.GetProperty("supabaseUrl").GetString()!, ownerBEl.GetProperty("teamId").GetString()!, ownerBEl.GetProperty("ownerUserId").GetString()!);

        var tmpDir = Path.Combine(Path.GetTempPath(), "runtime-vs-test-" + Guid.NewGuid().ToString("N"));
        try
        {
            var queue1 = new OwnerScopedQueue(tmpDir);
            foreach (var id in doc.RootElement.GetProperty("ownerAEventIds").EnumerateArray())
            {
                queue1.Enqueue(ownerA, new ActivityEvent { Id = id.GetString()!, OccurredAt = "2026-12-09T04:30:00.000Z" });
            }

            // Simulate IDE restart with a new queue instance
            var queue2 = new OwnerScopedQueue(tmpDir);
            Assert.Equal(0, queue2.Depth(ownerB));
            Assert.Equal(5, queue2.Depth(ownerA));

            // Simulate User A re-pairing and flushing
            var batch = queue2.Peek(ownerA);
            Assert.Equal(5, batch.Count);
            queue2.CommitResults(ownerA, batch.Select(e => e.Id), Array.Empty<string>());
            Assert.Equal(0, queue2.Depth(ownerA));
        }
        finally
        {
            if (Directory.Exists(tmpDir)) Directory.Delete(tmpDir, true);
        }
    }

    [Fact]
    public void ProjectResolver_AT1_TwoCsprojInOneSolutionMapToSameProject()
    {
        var resolver = new ProjectResolver(
            projects: new[] { ("proj-backend-uuid", "OrderPlatform") });

        var r1 = resolver.Resolve(@"C:\Repos\OrderPlatform\src\Api\OrderController.cs", @"C:\Repos\OrderPlatform\OrderPlatform.sln");
        var r2 = resolver.Resolve(@"C:\Repos\OrderPlatform\src\Domain\OrderService.cs", @"C:\Repos\OrderPlatform\OrderPlatform.sln");

        Assert.Equal("proj-backend-uuid", r1.ProjectId);
        Assert.Equal("proj-backend-uuid", r2.ProjectId);
        Assert.Equal(r1.ProjectId, r2.ProjectId);
    }

    [Fact]
    public void TodayWatermarkCalculator_NeverDoubleCountsSyncedHeartbeats()
    {
        var t0 = DateTimeOffset.Parse("2026-12-09T04:30:00Z");
        var t1 = DateTimeOffset.Parse("2026-12-09T04:32:00Z");
        var now = DateTimeOffset.Parse("2026-12-09T04:33:00Z");

        // Server already has 120s up to t1; only [t1, now] (60s) should be added.
        var displayed = TodayWatermarkCalculator.ComputeDisplayedProjectSeconds(
            serverProjectSeconds: 120,
            serverWatermarkUtc: t1,
            unsyncedEventsForProject: Array.Empty<ActivityEvent>(),
            sessionActive: true,
            sessionStartedUtc: t0,
            nowUtc: now);

        Assert.Equal(180, displayed);
    }
}
