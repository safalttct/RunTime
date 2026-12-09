using System;
using System.Collections.Generic;
using System.Linq;

namespace RunTime.VisualStudio.Core
{
    /// <summary>
    /// Combines server today-summary seconds with unsynced local events + live tail
    /// strictly after the last hydrated server watermark so intervals are never double-counted.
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
    }
}
