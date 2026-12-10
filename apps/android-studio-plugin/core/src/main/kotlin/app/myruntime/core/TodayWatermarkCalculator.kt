package app.myruntime.core

import java.time.Duration
import java.time.Instant

/**
 * Combines server today-summary seconds with unsynced local events + live tail
 * strictly after the last hydrated server watermark so intervals are never double-counted
 * and never drop between the last synced heartbeat and a midway today-summary refresh.
 */
object TodayWatermarkCalculator {
    fun computeDisplayedProjectSeconds(
        serverProjectSeconds: Int,
        serverWatermark: Instant?,
        unsyncedEventsForProject: List<ActivityEvent>,
        sessionActive: Boolean,
        sessionStartedAt: Instant?,
        now: Instant,
    ): Int {
        val watermark = serverWatermark ?: Instant.EPOCH
        var unsyncedSec = 0.0

        val bySession = unsyncedEventsForProject
            .mapNotNull { ev ->
                runCatching { ev to Instant.parse(ev.occurredAt) }.getOrNull()
            }
            .filter { (_, at) -> at.isAfter(watermark) }
            .groupBy { (ev, _) -> ev.sessionId ?: ev.id }

        var latestEventAt = watermark
        for ((_, items) in bySession) {
            val ordered = items.sortedBy { it.second }
            if (ordered.isEmpty()) continue

            val firstEvent = ordered[0].first
            val firstAt = ordered[0].second
            val continuesAcrossWatermark = serverWatermark != null &&
                firstEvent.type != "context_start" &&
                (sessionStartedAt == null || !sessionStartedAt.isAfter(watermark))
            if (continuesAcrossWatermark) {
                val bridge = Duration.between(watermark, firstAt).toMillis() / 1000.0
                if (bridge > 0 && bridge <= ProtocolConstants.CODING_GAP_SECONDS) {
                    unsyncedSec += bridge
                }
            }

            for (i in ordered.indices) {
                val (ev, at) = ordered[i]
                if (at.isAfter(latestEventAt)) latestEventAt = at
                if (ev.type == "context_stop") continue
                if (i + 1 >= ordered.size) continue
                val delta = Duration.between(at, ordered[i + 1].second).toMillis() / 1000.0
                if (delta > 0 && delta <= ProtocolConstants.CODING_GAP_SECONDS) {
                    unsyncedSec += delta
                }
            }
        }

        if (sessionActive && sessionStartedAt != null) {
            val tailStart = if (sessionStartedAt.isAfter(latestEventAt)) sessionStartedAt else latestEventAt
            if (now.isAfter(tailStart)) {
                val tail = minOf(
                    Duration.between(tailStart, now).toMillis() / 1000.0,
                    ProtocolConstants.CODING_GAP_SECONDS.toDouble(),
                )
                unsyncedSec += tail
            }
        }

        return maxOf(0, serverProjectSeconds) + maxOf(0, kotlin.math.floor(unsyncedSec).toInt())
    }

    fun resolveEffectiveWatermark(
        serverLastEventAt: String?,
        serverAsOf: String?,
        lastAckedBeforeFetch: Instant?,
        serverCodingSeconds: Int = 1,
    ): Instant? {
        if (!serverLastEventAt.isNullOrBlank()) {
            runCatching { Instant.parse(serverLastEventAt) }.getOrNull()?.let { return it }
        }
        val parsedAsOf = if (!serverAsOf.isNullOrBlank()) {
            runCatching { Instant.parse(serverAsOf) }.getOrNull()
        } else {
            null
        }
        return when {
            lastAckedBeforeFetch != null && parsedAsOf != null ->
                if (lastAckedBeforeFetch.isBefore(parsedAsOf)) lastAckedBeforeFetch else parsedAsOf
            lastAckedBeforeFetch != null -> lastAckedBeforeFetch
            // If the server has counted 0s today and we have not acked any events yet,
            // do NOT treat wall-clock asOf as a watermark (doing so would filter out unsynced
            // local events and overwrite an active local timer with 0).
            serverCodingSeconds <= 0 -> null
            else -> parsedAsOf
        }
    }
}
