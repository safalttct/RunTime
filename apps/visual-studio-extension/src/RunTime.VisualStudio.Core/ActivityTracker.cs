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

        public void RecordActivity(
            string? projectId,
            string? language,
            DateTimeOffset nowUtc,
            bool forceHeartbeat = false)
        {
            bool projectChanged = !string.Equals(projectId, _currentProjectId, StringComparison.OrdinalIgnoreCase);
            _currentProjectId = projectId;
            if (!string.IsNullOrWhiteSpace(language)) _currentLanguage = language;

            if (_contextActive && (nowUtc - _lastActivityUtc) >= _idleTimeout)
            {
                StopContext(_lastActivityUtc);
            }

            _lastActivityUtc = nowUtc;

            if (!_contextActive)
            {
                StartContext(nowUtc);
                return;
            }

            bool due = (nowUtc - _lastHeartbeatUtc) >= _heartbeatInterval;
            if (forceHeartbeat || projectChanged || due)
            {
                Emit("heartbeat", nowUtc);
                _lastHeartbeatUtc = nowUtc;
            }
        }

        public void CheckIdle(DateTimeOffset nowUtc)
        {
            if (_contextActive && (nowUtc - _lastActivityUtc) >= _idleTimeout)
            {
                StopContext(nowUtc);
            }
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
