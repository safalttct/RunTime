using System;
using System.Collections.Generic;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json.Serialization;

namespace RunTime.VisualStudio.Core
{
    public static class ProtocolConstants
    {
        public const int IngestBatchMax = 100;
        public const int DefaultBatchSize = 40;
        public const int TombstoneLimit = 5000;
        public const int DefaultIdleMinutes = 15;
        public const int CodingGapSeconds = 15 * 60;
        public const int HeartbeatIntervalSeconds = 2 * 60;
        public const string ClientAppVisualStudio = "visual_studio";
        public const string DefaultPortalUrl = "https://myruntime.vercel.app";
    }

    public sealed class ActivityEvent
    {
        [JsonPropertyName("id")]
        public string Id { get; set; } = string.Empty;

        [JsonPropertyName("occurredAt")]
        public string OccurredAt { get; set; } = string.Empty;

        [JsonPropertyName("source")]
        public string Source { get; set; } = "editor";

        [JsonPropertyName("type")]
        public string Type { get; set; } = "heartbeat";

        [JsonPropertyName("projectId")]
        [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
        public string? ProjectId { get; set; }

        [JsonPropertyName("language")]
        [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
        public string? Language { get; set; }

        [JsonPropertyName("sessionId")]
        [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
        public string? SessionId { get; set; }
    }

    public sealed class OwnerKey : IEquatable<OwnerKey>
    {
        public string SupabaseUrl { get; }
        public string TeamId { get; }
        public string OwnerUserId { get; }

        public OwnerKey(string supabaseUrl, string teamId, string ownerUserId)
        {
            SupabaseUrl = (supabaseUrl ?? string.Empty).Trim().TrimEnd('/').ToLowerInvariant();
            TeamId = (teamId ?? string.Empty).Trim().ToLowerInvariant();
            OwnerUserId = (ownerUserId ?? string.Empty).Trim().ToLowerInvariant();
        }

        public string StorageHash()
        {
            using var sha = SHA256.Create();
            var bytes = Encoding.UTF8.GetBytes($"{SupabaseUrl}|{TeamId}|{OwnerUserId}");
            var hash = sha.ComputeHash(bytes);
            var sb = new StringBuilder(hash.Length * 2);
            foreach (var b in hash) sb.Append(b.ToString("x2"));
            return sb.ToString();
        }

        public bool Equals(OwnerKey? other) =>
            other != null &&
            SupabaseUrl == other.SupabaseUrl &&
            TeamId == other.TeamId &&
            OwnerUserId == other.OwnerUserId;

        public override bool Equals(object? obj) => Equals(obj as OwnerKey);
        public override int GetHashCode() => $"{SupabaseUrl}|{TeamId}|{OwnerUserId}".GetHashCode();
    }

    public sealed class DeviceSession
    {
        public string DeviceId { get; set; } = string.Empty;
        public string Token { get; set; } = string.Empty;
        public string TeamId { get; set; } = string.Empty;
        public string OwnerUserId { get; set; } = string.Empty;
        public string SupabaseUrl { get; set; } = string.Empty;

        public OwnerKey ToOwnerKey() => new OwnerKey(SupabaseUrl, TeamId, OwnerUserId);
    }

    public sealed class ProjectSummaryRow
    {
        [JsonPropertyName("projectId")]
        public string? ProjectId { get; set; }

        [JsonPropertyName("codingSeconds")]
        public int CodingSeconds { get; set; }

        [JsonPropertyName("lastEventAt")]
        public string? LastEventAt { get; set; }
    }

    public sealed class TodaySummaryResponse
    {
        [JsonPropertyName("date")]
        public string Date { get; set; } = string.Empty;

        [JsonPropertyName("ownerUserId")]
        public string? OwnerUserId { get; set; }

        [JsonPropertyName("teamId")]
        public string? TeamId { get; set; }

        [JsonPropertyName("asOf")]
        public string? AsOf { get; set; }

        [JsonPropertyName("lastEventAt")]
        public string? LastEventAt { get; set; }

        [JsonPropertyName("codingSeconds")]
        public int CodingSeconds { get; set; }

        [JsonPropertyName("projects")]
        public List<ProjectSummaryRow> Projects { get; set; } = new List<ProjectSummaryRow>();
    }

    public static class TrustRules
    {
        public static bool IsTrustedSupabaseUrl(string? raw)
        {
            if (string.IsNullOrWhiteSpace(raw)) return false;
            if (!Uri.TryCreate(raw!.Trim(), UriKind.Absolute, out var uri)) return false;
            if (!string.IsNullOrEmpty(uri.UserInfo)) return false;
            if (uri.Scheme == Uri.UriSchemeHttps)
            {
                return uri.Host.EndsWith(".supabase.co", StringComparison.OrdinalIgnoreCase);
            }
            return uri.Scheme == Uri.UriSchemeHttp &&
                   (string.Equals(uri.Host, "localhost", StringComparison.OrdinalIgnoreCase) ||
                    uri.Host == "127.0.0.1");
        }

        public static bool IsTrustedPortalUrl(string? raw)
        {
            if (string.IsNullOrWhiteSpace(raw)) return false;
            if (!Uri.TryCreate(raw!.Trim(), UriKind.Absolute, out var uri)) return false;
            if (!string.IsNullOrEmpty(uri.UserInfo)) return false;
            if (uri.Scheme == Uri.UriSchemeHttps)
            {
                return string.Equals(uri.Host, "myruntime.vercel.app", StringComparison.OrdinalIgnoreCase);
            }
            return uri.Scheme == Uri.UriSchemeHttp &&
                   (string.Equals(uri.Host, "localhost", StringComparison.OrdinalIgnoreCase) ||
                    uri.Host == "127.0.0.1");
        }
    }
}
