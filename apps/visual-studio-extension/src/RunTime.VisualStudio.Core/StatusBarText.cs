using System;

namespace RunTime.VisualStudio.Core
{
    /// <summary>
    /// Builds the Visual Studio status bar line. Wording mirrors the VS Code extension:
    /// the current project's time comes first, with the all-projects total for the day in parentheses.
    /// </summary>
    public static class StatusBarText
    {
        /// <summary>Same wording as the VS Code status bar: "0 mins", "1 hr", "3 hrs 8 mins".</summary>
        public static string FormatDuration(int totalSeconds)
        {
            int seconds = Math.Max(0, totalSeconds);
            int h = seconds / 3600;
            int m = (seconds % 3600) / 60;

            if (h == 0 && m == 0) return "0 mins";

            string hours = h == 1 ? "1 hr" : $"{h} hrs";
            string mins = m == 1 ? "1 min" : $"{m} mins";
            if (h == 0) return mins;
            if (m == 0) return hours;
            return $"{hours} {mins}";
        }

        /// <summary>
        /// Example: "Tamimah.Gtcc: 40 mins today (all 2 hrs 50 mins) | Synced".
        /// <paramref name="projectLabel"/> is the resolved project name, or "Unassigned" when no project matched.
        /// </summary>
        public static string Build(bool signedIn, string? projectLabel, int projectSeconds, int totalSeconds, int pendingEvents)
        {
            if (!signedIn)
            {
                return "RunTime: not signed in (Tools > RunTime > Sign In...)";
            }

            string label = string.IsNullOrWhiteSpace(projectLabel) ? "Unassigned" : projectLabel!.Trim();
            string sync = pendingEvents > 0 ? $"Pending {pendingEvents}" : "Synced";
            return $"{label}: {FormatDuration(projectSeconds)} today (all {FormatDuration(totalSeconds)}) | {sync}";
        }
    }
}
