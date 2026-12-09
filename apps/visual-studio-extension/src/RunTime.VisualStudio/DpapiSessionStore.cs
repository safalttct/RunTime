using System;
using System.IO;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using RunTime.VisualStudio.Core;

namespace RunTime.VisualStudio
{
    /// <summary>
    /// Stores the RunTime device session encrypted with Windows DPAPI (CurrentUser)
    /// under %LOCALAPPDATA%\RunTime\VisualStudio so in-place VSIX updates preserve sign-in.
    /// </summary>
    internal sealed class DpapiSessionStore
    {
        private readonly string _sessionPath;

        public DpapiSessionStore(string appDataDir)
        {
            Directory.CreateDirectory(appDataDir);
            _sessionPath = Path.Combine(appDataDir, "session.dat");
        }

        public DeviceSession? Load()
        {
            if (!File.Exists(_sessionPath)) return null;
            try
            {
                var protectedBytes = File.ReadAllBytes(_sessionPath);
                var plainBytes = ProtectedData.Unprotect(protectedBytes, null, DataProtectionScope.CurrentUser);
                var json = Encoding.UTF8.GetString(plainBytes);
                return JsonSerializer.Deserialize<DeviceSession>(json);
            }
            catch
            {
                return null;
            }
        }

        public void Save(DeviceSession session)
        {
            var json = JsonSerializer.Serialize(session);
            var plainBytes = Encoding.UTF8.GetBytes(json);
            var protectedBytes = ProtectedData.Protect(plainBytes, null, DataProtectionScope.CurrentUser);
            var tmp = _sessionPath + ".tmp." + Guid.NewGuid().ToString("N");
            File.WriteAllBytes(tmp, protectedBytes);
            if (File.Exists(_sessionPath))
            {
                File.Replace(tmp, _sessionPath, null);
            }
            else
            {
                File.Move(tmp, _sessionPath);
            }
        }

        public void Clear()
        {
            if (File.Exists(_sessionPath)) File.Delete(_sessionPath);
        }
    }
}
