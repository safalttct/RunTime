using System;
using System.IO;
using System.Text.Json;

namespace RunTime.VisualStudio.Core
{
    public sealed class InstallMarker
    {
        public string Version { get; set; } = string.Empty;
        public string InstallDir { get; set; } = string.Empty;
        public string InstalledAt { get; set; } = string.Empty;
    }

    /// <summary>
    /// Mirrors the VS Code / Cursor extension's install-marker check:
    /// - Uninstall + reinstall (marker missing, or install folder changed with version &lt;= previous) =&gt; force Sign In.
    /// - In-place VSIX update (marker present, install folder changed with version &gt; previous) =&gt; preserve Sign In.
    /// - Normal restart (same install folder) =&gt; preserve Sign In.
    /// </summary>
    public sealed class InstallMarkerStore
    {
        private readonly string _markerPath;

        public InstallMarkerStore(string appDataDir)
        {
            Directory.CreateDirectory(appDataDir);
            _markerPath = Path.Combine(appDataDir, "install-marker.json");
        }

        public bool ShouldForceResignIn(bool hasSession, string currentVersion, string currentInstallDir)
        {
            var normalizedDir = NormalizeDir(currentInstallDir);
            var normalizedVersion = (currentVersion ?? string.Empty).Trim();

            if (!hasSession)
            {
                Write(normalizedVersion, normalizedDir);
                return false;
            }

            var previous = Read();
            Write(normalizedVersion, normalizedDir);

            if (previous == null)
            {
                // Marker was deleted on uninstall (or missing from a pre-marker install).
                return true;
            }

            if (string.Equals(NormalizeDir(previous.InstallDir), normalizedDir, StringComparison.OrdinalIgnoreCase))
            {
                // Same installation folder: normal VS restart.
                return false;
            }

            // Different installation folder: keep login ONLY on a strict forward version upgrade (in-place update).
            return !IsNewerVersion(normalizedVersion, previous.Version);
        }

        public void Clear()
        {
            if (File.Exists(_markerPath))
            {
                File.Delete(_markerPath);
            }
        }

        public static bool IsNewerVersion(string candidate, string previous)
        {
            if (!TryParseSemver(candidate, out var c) || !TryParseSemver(previous, out var p))
            {
                return false;
            }
            if (c.Major != p.Major) return c.Major > p.Major;
            if (c.Minor != p.Minor) return c.Minor > p.Minor;
            return c.Patch > p.Patch;
        }

        private static bool TryParseSemver(string raw, out (int Major, int Minor, int Patch) result)
        {
            result = default;
            if (string.IsNullOrWhiteSpace(raw)) return false;
            var core = raw.Trim().Split('-')[0];
            var parts = core.Split('.');
            if (parts.Length < 2 || parts.Length > 4) return false;
            if (!int.TryParse(parts[0], out var major)) return false;
            if (!int.TryParse(parts[1], out var minor)) return false;
            var patch = 0;
            if (parts.Length >= 3 && !int.TryParse(parts[2], out patch)) return false;
            result = (major, minor, patch);
            return true;
        }

        private InstallMarker? Read()
        {
            if (!File.Exists(_markerPath)) return null;
            try
            {
                var json = File.ReadAllText(_markerPath);
                return JsonSerializer.Deserialize<InstallMarker>(json);
            }
            catch
            {
                return null;
            }
        }

        private void Write(string version, string installDir)
        {
            try
            {
                var marker = new InstallMarker
                {
                    Version = version,
                    InstallDir = installDir,
                    InstalledAt = DateTimeOffset.UtcNow.ToString("O"),
                };
                var json = JsonSerializer.Serialize(marker);
                var tmp = _markerPath + ".tmp." + Guid.NewGuid().ToString("N");
                File.WriteAllText(tmp, json);
                if (File.Exists(_markerPath))
                {
                    File.Replace(tmp, _markerPath, null);
                }
                else
                {
                    File.Move(tmp, _markerPath);
                }
            }
            catch
            {
                // Best-effort marker write; never crash package initialization.
            }
        }

        private static string NormalizeDir(string? dir)
        {
            if (string.IsNullOrWhiteSpace(dir)) return string.Empty;
            return dir!.Trim().TrimEnd('\\', '/');
        }
    }
}
