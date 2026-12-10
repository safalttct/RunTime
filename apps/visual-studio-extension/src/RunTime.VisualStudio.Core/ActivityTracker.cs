using System;

namespace RunTime.VisualStudio.Core
{
    public sealed class ActivityTracker
    {
        private readonly string _windowInstanceId = Guid.NewGuid().ToString("D");
        private readonly Action<ActivityEvent> _onEvent;
        private readonly TimeSpan _idleTimeout;
        private readonly TimeSpan _heartbeatInterval = TimeSpan.FromSeconds(ProtocolConstants.HeartbeatIntervalSeconds);

        private bool _contextActive;
        private string? _sessionId;
        private DateTimeOffset _lastActivityUtc;
        private DateTimeOffset _lastHeartbeatUtc;
        private string? _currentProjectId;
        private string? _currentLanguage;

        public ActivityTracker(Action<ActivityEvent> onEvent, int idleMinutes = ProtocolConstants.DefaultIdleMinutes)
        {
            _onEvent = onEvent;
            var clamped = Math.Max(1, Math.Min(120, idleMinutes));
            _idleTimeout = TimeSpan.FromMinutes(clamped);
        }

        public bool IsActive => _contextActive;
        public DateTimeOffset? SessionStartedUtc { get; private set; }
        public DateTimeOffset? LastActivityUtc => _contextActive ? _lastActivityUtc : (DateTimeOffset?)null;
        public string? CurrentProjectId => _currentProjectId;

        public void RecordActivity(
            string? projectId,
            string? language,
            DateTimeOffset nowUtc,
            bool forceHeartbeat = false)
        {
            // Check idle BEFORE mutating current project so any idle stop closes the previous project at its last real activity.
            if (_contextActive && (nowUtc - _lastActivityUtc) >= _idleTimeout)
            {
                StopContext(_lastActivityUtc);
            }

            bool projectChanged = !string.Equals(projectId, _currentProjectId, StringComparison.OrdinalIgnoreCase);

            // When switching projects while active, close the previous project cleanly at its last real activity
            // and open a fresh session for the new project so Project A stops accruing immediately.
            if (_contextActive && projectChanged)
            {
                StopContext(_lastActivityUtc);
            }

            _currentProjectId = projectId;
            if (!string.IsNullOrWhiteSpace(language)) _currentLanguage = language;

            _lastActivityUtc = nowUtc;

            if (!_contextActive)
            {
                StartContext(nowUtc);
                return;
            }

            bool due = (nowUtc - _lastHeartbeatUtc) >= _heartbeatInterval;
            if (forceHeartbeat || due)
            {
                Emit("heartbeat", nowUtc);
                _lastHeartbeatUtc = nowUtc;
            }
        }

        /// <summary>
        /// Checks whether the user has been idle for at least the configured timeout.
        /// Stops the session at <see cref="_lastActivityUtc"/> (never <paramref name="nowUtc"/>)
        /// so unattended idle/sleep gaps add zero coding seconds.
        /// </summary>
        public void CheckIdle(DateTimeOffset nowUtc)
        {
            if (_contextActive && (nowUtc - _lastActivityUtc) >= _idleTimeout)
            {
                StopContext(_lastActivityUtc);
            }
        }

        /// <summary>Stops an active session at its last recorded real activity (for shutdown/close).</summary>
        public void StopAtLastActivity()
        {
            if (!_contextActive) return;
            StopContext(_lastActivityUtc);
        }

        public void StopContext(DateTimeOffset nowUtc)
        {
            if (!_contextActive) return;
            Emit("context_stop", nowUtc);
            _contextActive = false;
            _sessionId = null;
            SessionStartedUtc = null;
        }

        private void StartContext(DateTimeOffset nowUtc)
        {
            _contextActive = true;
            SessionStartedUtc = nowUtc;
            _sessionId = $"{ProtocolConstants.ClientAppVisualStudio}:{_windowInstanceId}:{Guid.NewGuid():D}";
            Emit("context_start", nowUtc);
            Emit("heartbeat", nowUtc);
            _lastHeartbeatUtc = nowUtc;
        }

        private void Emit(string type, DateTimeOffset nowUtc)
        {
            _onEvent(new ActivityEvent
            {
                Id = Guid.NewGuid().ToString("D"),
                OccurredAt = nowUtc.ToUniversalTime().ToString("O"),
                Source = "editor",
                Type = type,
                ProjectId = _currentProjectId,
                Language = _currentLanguage,
                SessionId = _sessionId,
            });
        }
    }
}
