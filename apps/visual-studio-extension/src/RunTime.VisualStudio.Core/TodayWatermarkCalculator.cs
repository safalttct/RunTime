using System;
using System.Collections.Generic;
using System.Linq;

namespace RunTime.VisualStudio.Core
{
    /// <summary>
    /// Combines server today-summary seconds with unsynced local events + live tail
    /// strictly after the last hydrated server watermark so intervals are never double-counted
    /// and never drop between the last synced heartbeat and a midway today-summary refresh.
    /// </summary>
    public static class TodayWatermarkCalculator
    {
        public static int ComputeDisplayedProjectSeconds(
            int serverProjectSeconds,
            DateTimeOffset? serverWatermarkUtc,
            IEnumerable<ActivityEvent> unsyncedEventsForProject,
            bool sessionActive,
            DateTimeOffset? sessionStartedUtc,
            DateTimeOffset nowUtc)
        {
            var watermark = serverWatermarkUtc ?? DateTimeOffset.MinValue;
            double unsyncedSec = 0;

            var bySession = unsyncedEventsForProject
                .Select(e => new { Event = e, At = DateTimeOffset.Parse(e.OccurredAt) })
                .Where(x => x.At > watermark)
                .GroupBy(x => x.Event.SessionId ?? x.Event.Id);

            DateTimeOffset latestEventAt = watermark;
            foreach (var group in bySession)
            {
                var ordered = group.OrderBy(x => x.At).ToList();
                if (ordered.Count == 0) continue;

                // Bridge from the server's last counted event to the first unsynced event of an ongoing session.
                // Without this bridge, a single unsynced heartbeat after the watermark loses [watermark, firstUnsynced].
                bool continuesAcrossWatermark = serverWatermarkUtc.HasValue
                    && ordered[0].Event.Type != "context_start"
                    && (!sessionStartedUtc.HasValue || sessionStartedUtc.Value <= watermark);
                if (continuesAcrossWatermark)
                {
                    var bridge = (ordered[0].At - watermark).TotalSeconds;
                    if (bridge > 0 && bridge <= ProtocolConstants.CodingGapSeconds)
                    {
                        unsyncedSec += bridge;
                    }
                }

                for (int i = 0; i < ordered.Count; i++)
                {
                    if (ordered[i].At > latestEventAt) latestEventAt = ordered[i].At;
                    if (ordered[i].Event.Type == "context_stop") continue;
                    if (i + 1 >= ordered.Count) continue;
                    var delta = (ordered[i + 1].At - ordered[i].At).TotalSeconds;
                    if (delta > 0 && delta <= ProtocolConstants.CodingGapSeconds)
                    {
                        unsyncedSec += delta;
                    }
                }
            }

            if (sessionActive && sessionStartedUtc.HasValue)
            {
                var tailStart = sessionStartedUtc.Value > latestEventAt ? sessionStartedUtc.Value : latestEventAt;
                if (nowUtc > tailStart)
                {
                    var tail = Math.Min((nowUtc - tailStart).TotalSeconds, ProtocolConstants.CodingGapSeconds);
                    unsyncedSec += tail;
                }
            }

            return Math.Max(0, serverProjectSeconds) + Math.Max(0, (int)Math.Floor(unsyncedSec));
        }

        /// <summary>
        /// Determines the true server-counted watermark for a summary payload.
        /// Prefers the server's explicit lastEventAt when present; otherwise falls back to the minimum
        /// of server asOf and the last local event acknowledged prior to the fetch so live un-heartbeated
        /// time is never clipped by a wall-clock asOf timestamp.
        /// </summary>
        public static DateTimeOffset? ResolveEffectiveWatermark(
            string? serverLastEventAt,
            string? serverAsOf,
            DateTimeOffset? lastAckedBeforeFetchUtc)
        {
            if (!string.IsNullOrWhiteSpace(serverLastEventAt) &&
                DateTimeOffset.TryParse(serverLastEventAt, out var parsedLast))
            {
                return parsedLast;
            }

            DateTimeOffset? parsedAsOf = null;
            if (!string.IsNullOrWhiteSpace(serverAsOf) &&
                DateTimeOffset.TryParse(serverAsOf, out var asOf))
            {
                parsedAsOf = asOf;
            }

            if (lastAckedBeforeFetchUtc.HasValue && parsedAsOf.HasValue)
            {
                return lastAckedBeforeFetchUtc.Value < parsedAsOf.Value
                    ? lastAckedBeforeFetchUtc.Value
                    : parsedAsOf.Value;
            }
            return lastAckedBeforeFetchUtc ?? parsedAsOf;
        }
    }
}
