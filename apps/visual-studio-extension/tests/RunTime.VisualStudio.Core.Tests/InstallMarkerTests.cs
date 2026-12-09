using System;
using System.IO;
using RunTime.VisualStudio.Core;
using Xunit;

namespace RunTime.VisualStudio.Core.Tests
{
    public sealed class InstallMarkerTests : IDisposable
    {
        private readonly string _dir;

        public InstallMarkerTests()
        {
            _dir = Path.Combine(Path.GetTempPath(), "rt-marker-test-" + Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(_dir);
        }

        public void Dispose()
        {
            try { Directory.Delete(_dir, true); } catch { }
        }

        [Fact]
        public void NormalRestart_SameFolder_KeepsLogin()
        {
            var store = new InstallMarkerStore(_dir);
            Assert.False(store.ShouldForceResignIn(hasSession: false, "0.1.3", @"C:\VS\Extensions\abc123"));
            Assert.False(store.ShouldForceResignIn(hasSession: true, "0.1.3", @"C:\VS\Extensions\abc123\"));
        }

        [Fact]
        public void InPlaceUpdate_NewerVersionDifferentFolder_KeepsLogin()
        {
            var store = new InstallMarkerStore(_dir);
            Assert.False(store.ShouldForceResignIn(hasSession: false, "0.1.3", @"C:\VS\Extensions\abc123"));
            Assert.False(store.ShouldForceResignIn(hasSession: true, "0.1.4", @"C:\VS\Extensions\def456"));
        }

        [Fact]
        public void UninstallAndReinstall_SameVersionDifferentFolder_ForcesResignIn()
        {
            var store = new InstallMarkerStore(_dir);
            Assert.False(store.ShouldForceResignIn(hasSession: false, "0.1.3", @"C:\VS\Extensions\abc123"));
            Assert.True(store.ShouldForceResignIn(hasSession: true, "0.1.3", @"C:\VS\Extensions\def456"));
        }

        [Fact]
        public void UninstallClearedMarker_NextInstallForcesResignInEvenIfNewerVersion()
        {
            var store = new InstallMarkerStore(_dir);
            Assert.False(store.ShouldForceResignIn(hasSession: false, "0.1.3", @"C:\VS\Extensions\abc123"));
            store.Clear();
            Assert.True(store.ShouldForceResignIn(hasSession: true, "0.1.4", @"C:\VS\Extensions\def456"));
        }

        [Fact]
        public void MissingMarkerWithExistingSession_ForcesResignIn()
        {
            var store = new InstallMarkerStore(_dir);
            Assert.True(store.ShouldForceResignIn(hasSession: true, "0.1.3", @"C:\VS\Extensions\abc123"));
            // Subsequent restart after marker is written keeps login.
            Assert.False(store.ShouldForceResignIn(hasSession: true, "0.1.3", @"C:\VS\Extensions\abc123"));
        }
    }
}
