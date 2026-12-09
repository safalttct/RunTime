using System;

namespace RunTime.VisualStudio
{
    /// <summary>Builds the Visual Studio status bar line. Mirrors the VS Code extension's labels.</summary>
    internal static class StatusBarText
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

        public static string Build(bool signedIn, int todaySeconds, int pendingEvents)
        {
            if (!signedIn)
            {
                return "RunTime: not signed in (Tools > RunTime > Sign In...)";
            }

            string sync = pendingEvents > 0 ? $"Pending {pendingEvents}" : "Synced";
            return $"RunTime: {FormatDuration(todaySeconds)} today | {sync}";
        }
    }
}
