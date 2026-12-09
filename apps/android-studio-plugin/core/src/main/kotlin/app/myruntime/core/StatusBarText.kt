package app.myruntime.core

object StatusBarText {
    fun formatDuration(totalSeconds: Int): String {
        val seconds = maxOf(0, totalSeconds)
        val h = seconds / 3600
        val m = (seconds % 3600) / 60
        if (h == 0 && m == 0) return "0 mins"
        val hours = if (h == 1) "1 hr" else "$h hrs"
        val mins = if (m == 1) "1 min" else "$m mins"
        return when {
            h == 0 -> mins
            m == 0 -> hours
            else -> "$hours $mins"
        }
    }

    fun build(signedIn: Boolean, todaySeconds: Int, pendingEvents: Int): String {
        if (!signedIn) {
            return "RunTime: Sign in"
        }
        val sync = if (pendingEvents > 0) "Pending $pendingEvents" else "Synced"
        return "RunTime: ${formatDuration(todaySeconds)} today | $sync"
    }
}
