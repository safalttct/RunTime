package app.myruntime.core

import com.google.gson.Gson
import java.nio.file.Files
import java.nio.file.Path
import java.nio.file.StandardCopyOption
import java.util.UUID

data class QueueBucketState(
    val events: List<ActivityEvent> = emptyList(),
    val tombstones: List<String> = emptyList(),
)

data class BatchSendResult(
    val acked: MutableSet<String> = linkedSetOf(),
    val rejected: MutableList<ActivityEvent> = mutableListOf(),
    var error: Throwable? = null,
)

class OwnerScopedQueue(private val storageDir: Path) {
    private val gson = Gson()
    private val lock = Any()

    init {
        Files.createDirectories(storageDir)
    }

    fun enqueue(owner: OwnerKey, event: ActivityEvent) = synchronized(lock) {
        val state = readBucket(owner)
        val tombstones = state.tombstones.toSet()
        val merged = mergeById(state.events, listOf(event), tombstones)
        writeBucket(owner, state.copy(events = merged))
    }

    fun peek(owner: OwnerKey, maxCount: Int = ProtocolConstants.DEFAULT_BATCH_SIZE): List<ActivityEvent> =
        synchronized(lock) {
            readBucket(owner).events.take(minOf(maxCount, ProtocolConstants.INGEST_BATCH_MAX))
        }

    fun depth(owner: OwnerKey): Int = synchronized(lock) { readBucket(owner).events.size }

    fun commitResults(owner: OwnerKey, ackedIds: Collection<String>, rejectedIds: Collection<String>) =
        synchronized(lock) {
            val state = readBucket(owner)
            val updatedTombstones = addTombstones(state.tombstones, ackedIds + rejectedIds)
            val merged = mergeById(state.events, emptyList(), updatedTombstones.toSet())
            writeBucket(owner, QueueBucketState(events = merged, tombstones = updatedTombstones))
        }

    private fun bucketPath(owner: OwnerKey): Path =
        storageDir.resolve("queue-${owner.storageHash()}.json")

    private fun readBucket(owner: OwnerKey): QueueBucketState {
        val path = bucketPath(owner)
        if (!Files.exists(path)) return QueueBucketState()
        return runCatching {
            gson.fromJson(Files.readString(path), QueueBucketState::class.java) ?: QueueBucketState()
        }.getOrDefault(QueueBucketState())
    }

    private fun writeBucket(owner: OwnerKey, state: QueueBucketState) {
        val path = bucketPath(owner)
        val tmp = storageDir.resolve("${path.fileName}.tmp.${UUID.randomUUID()}")
        Files.writeString(tmp, gson.toJson(state))
        Files.move(tmp, path, StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING)
    }

    companion object {
        fun mergeById(
            a: List<ActivityEvent>,
            b: List<ActivityEvent>,
            tombstones: Set<String>,
        ): List<ActivityEvent> {
            val map = linkedMapOf<String, ActivityEvent>()
            for (ev in a + b) {
                if (ev.id in tombstones) continue
                map[ev.id] = ev
            }
            return map.values.sortedWith(compareBy({ it.occurredAt }, { it.id }))
        }

        fun addTombstones(existing: List<String>, added: Collection<String>): List<String> {
            val set = linkedSetOf<String>()
            set.addAll(existing)
            set.addAll(added)
            val list = set.toList()
            return if (list.size > ProtocolConstants.TOMBSTONE_LIMIT) {
                list.takeLast(ProtocolConstants.TOMBSTONE_LIMIT)
            } else {
                list
            }
        }

        fun sendBatchWithIsolation(
            batch: List<ActivityEvent>,
            send: (List<ActivityEvent>) -> List<String>,
            isPermanentRejection: (Throwable) -> Boolean,
        ): BatchSendResult {
            val result = BatchSendResult()
            fun visit(items: List<ActivityEvent>) {
                if (result.error != null || items.isEmpty()) return
                try {
                    result.acked.addAll(send(items))
                } catch (err: Throwable) {
                    if (!isPermanentRejection(err)) {
                        result.error = err
                        return
                    }
                    if (items.size == 1) {
                        result.rejected.add(items[0])
                        return
                    }
                    val mid = (items.size + 1) / 2
                    visit(items.subList(0, mid))
                    visit(items.subList(mid, items.size))
                }
            }
            visit(batch)
            return result
        }
    }
}
