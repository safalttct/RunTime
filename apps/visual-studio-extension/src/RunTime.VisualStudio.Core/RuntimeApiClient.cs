using System;
using System.Collections.Generic;
using System.Net;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Text;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;

namespace RunTime.VisualStudio.Core
{
    public sealed class DeviceAuthException : Exception
    {
        public HttpStatusCode StatusCode { get; }
        public DeviceAuthException(HttpStatusCode statusCode, string message) : base(message)
        {
            StatusCode = statusCode;
        }
    }

    public sealed class IngestHttpException : Exception
    {
        public HttpStatusCode StatusCode { get; }
        public IngestHttpException(HttpStatusCode statusCode, string message) : base(message)
        {
            StatusCode = statusCode;
        }

        public bool IsPermanentRejection
        {
            get
            {
                int code = (int)StatusCode;
                return code >= 400 && code < 500 && code != 401 && code != 403 && code != 408 && code != 429;
            }
        }
    }

    public sealed class RuntimeApiClient
    {
        private readonly HttpClient _http;
        private readonly JsonSerializerOptions _json = new JsonSerializerOptions
        {
            PropertyNameCaseInsensitive = true,
        };

        public RuntimeApiClient(HttpClient? http = null)
        {
            _http = http ?? new HttpClient { Timeout = TimeSpan.FromSeconds(15) };
        }

        public async Task<DeviceSession> PairCompleteAsync(
            string supabaseUrl,
            string code,
            string label,
            string clientVersion,
            CancellationToken ct = default)
        {
            if (!TrustRules.IsTrustedSupabaseUrl(supabaseUrl))
                throw new InvalidOperationException("Untrusted Supabase URL.");

            var payload = new
            {
                code = code.Trim().ToUpperInvariant(),
                source = "editor",
                label = label.Trim(),
                clientApp = ProtocolConstants.ClientAppVisualStudio,
                clientVersion,
            };

            using var req = new HttpRequestMessage(HttpMethod.Post, $"{TrimSlash(supabaseUrl)}/functions/v1/pair-complete")
            {
                Content = new StringContent(JsonSerializer.Serialize(payload), Encoding.UTF8, "application/json"),
            };
            using var res = await _http.SendAsync(req, ct).ConfigureAwait(false);
            var text = await res.Content.ReadAsStringAsync().ConfigureAwait(false);
            if (!res.IsSuccessStatusCode)
                throw new InvalidOperationException($"Pairing failed ({(int)res.StatusCode}): {text}");

            using var doc = JsonDocument.Parse(text);
            var root = doc.RootElement;
            return new DeviceSession
            {
                DeviceId = root.GetProperty("deviceId").GetString() ?? string.Empty,
                Token = root.GetProperty("token").GetString() ?? string.Empty,
                TeamId = root.GetProperty("teamId").GetString() ?? string.Empty,
                OwnerUserId = root.TryGetProperty("ownerUserId", out var own) ? (own.GetString() ?? string.Empty) : string.Empty,
                SupabaseUrl = TrimSlash(supabaseUrl),
            };
        }

        public async Task<IReadOnlyList<string>> IngestAsync(
            DeviceSession session,
            IReadOnlyList<ActivityEvent> events,
            CancellationToken ct = default)
        {
            if (!TrustRules.IsTrustedSupabaseUrl(session.SupabaseUrl))
                throw new InvalidOperationException("Untrusted Supabase URL.");

            using var req = new HttpRequestMessage(HttpMethod.Post, $"{TrimSlash(session.SupabaseUrl)}/functions/v1/ingest")
            {
                Content = new StringContent(JsonSerializer.Serialize(new { events }), Encoding.UTF8, "application/json"),
            };
            req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", session.Token);

            using var res = await _http.SendAsync(req, ct).ConfigureAwait(false);
            var text = await res.Content.ReadAsStringAsync().ConfigureAwait(false);
            if (res.StatusCode == HttpStatusCode.Unauthorized || res.StatusCode == HttpStatusCode.Forbidden)
                throw new DeviceAuthException(res.StatusCode, text);
            if (!res.IsSuccessStatusCode)
                throw new IngestHttpException(res.StatusCode, text);

            using var doc = JsonDocument.Parse(text);
            var acked = new List<string>();
            if (doc.RootElement.TryGetProperty("ackedIds", out var arr) && arr.ValueKind == JsonValueKind.Array)
            {
                foreach (var item in arr.EnumerateArray())
                {
                    var id = item.GetString();
                    if (!string.IsNullOrEmpty(id)) acked.Add(id!);
                }
            }
            return acked;
        }

        public async Task<TodaySummaryResponse?> FetchTodaySummaryAsync(
            DeviceSession session,
            CancellationToken ct = default)
        {
            if (!TrustRules.IsTrustedSupabaseUrl(session.SupabaseUrl)) return null;

            using var req = new HttpRequestMessage(HttpMethod.Get, $"{TrimSlash(session.SupabaseUrl)}/functions/v1/today-summary");
            req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", session.Token);

            using var res = await _http.SendAsync(req, ct).ConfigureAwait(false);
            if (res.StatusCode == HttpStatusCode.Unauthorized || res.StatusCode == HttpStatusCode.Forbidden)
                throw new DeviceAuthException(res.StatusCode, "Device token rejected.");
            if (!res.IsSuccessStatusCode) return null;

            var text = await res.Content.ReadAsStringAsync().ConfigureAwait(false);
            return JsonSerializer.Deserialize<TodaySummaryResponse>(text, _json);
        }

        public async Task<IReadOnlyList<ProjectRef>> FetchProjectsAsync(
            DeviceSession session,
            CancellationToken ct = default)
        {
            if (!TrustRules.IsTrustedSupabaseUrl(session.SupabaseUrl)) return Array.Empty<ProjectRef>();

            using var req = new HttpRequestMessage(HttpMethod.Get, $"{TrimSlash(session.SupabaseUrl)}/functions/v1/projects");
            req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", session.Token);

            using var res = await _http.SendAsync(req, ct).ConfigureAwait(false);
            if (res.StatusCode == HttpStatusCode.Unauthorized || res.StatusCode == HttpStatusCode.Forbidden)
                throw new DeviceAuthException(res.StatusCode, "Device token rejected.");
            if (!res.IsSuccessStatusCode) return Array.Empty<ProjectRef>();

            var text = await res.Content.ReadAsStringAsync().ConfigureAwait(false);
            using var doc = JsonDocument.Parse(text);
            var arr = doc.RootElement.ValueKind == JsonValueKind.Array
                ? doc.RootElement
                : (doc.RootElement.TryGetProperty("projects", out var p) && p.ValueKind == JsonValueKind.Array ? p : default);
            if (arr.ValueKind != JsonValueKind.Array) return Array.Empty<ProjectRef>();

            var list = new List<ProjectRef>();
            foreach (var item in arr.EnumerateArray())
            {
                var id = item.TryGetProperty("id", out var idEl) ? idEl.GetString() : null;
                var name = item.TryGetProperty("name", out var nameEl) ? nameEl.GetString() : null;
                if (!string.IsNullOrEmpty(id) && !string.IsNullOrEmpty(name))
                    list.Add(new ProjectRef(id!, name!));
            }
            return list;
        }

        public async Task<IReadOnlyDictionary<string, string>> FetchProjectAliasesAsync(
            DeviceSession session,
            CancellationToken ct = default)
        {
            var map = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            if (!TrustRules.IsTrustedSupabaseUrl(session.SupabaseUrl)) return map;

            using var req = new HttpRequestMessage(HttpMethod.Get, $"{TrimSlash(session.SupabaseUrl)}/functions/v1/project-aliases");
            req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", session.Token);

            using var res = await _http.SendAsync(req, ct).ConfigureAwait(false);
            if (res.StatusCode == HttpStatusCode.Unauthorized || res.StatusCode == HttpStatusCode.Forbidden)
                throw new DeviceAuthException(res.StatusCode, "Device token rejected.");
            if (!res.IsSuccessStatusCode) return map;

            var text = await res.Content.ReadAsStringAsync().ConfigureAwait(false);
            using var doc = JsonDocument.Parse(text);
            var arr = doc.RootElement.ValueKind == JsonValueKind.Array
                ? doc.RootElement
                : (doc.RootElement.TryGetProperty("aliases", out var a) && a.ValueKind == JsonValueKind.Array ? a : default);
            if (arr.ValueKind != JsonValueKind.Array) return map;

            foreach (var item in arr.EnumerateArray())
            {
                var alias = item.TryGetProperty("alias", out var alEl) ? alEl.GetString() : null;
                var pid = item.TryGetProperty("projectId", out var pidEl)
                    ? pidEl.GetString()
                    : (item.TryGetProperty("project_id", out var pid2) ? pid2.GetString() : null);
                if (!string.IsNullOrEmpty(alias) && !string.IsNullOrEmpty(pid))
                    map[alias!] = pid!;
            }
            return map;
        }

        /// <summary>
        /// Finds or creates the team project for a git repository name (same endpoint the VS Code extension uses).
        /// Returns null when the server did not return a usable project.
        /// </summary>
        public async Task<ProjectRef?> EnsureProjectAsync(
            DeviceSession session,
            string repoName,
            CancellationToken ct = default)
        {
            if (!TrustRules.IsTrustedSupabaseUrl(session.SupabaseUrl)) return null;
            var name = repoName.Trim();
            if (name.Length == 0 || name.Length > 120) return null;

            using var req = new HttpRequestMessage(HttpMethod.Post, $"{TrimSlash(session.SupabaseUrl)}/functions/v1/projects")
            {
                Content = new StringContent(JsonSerializer.Serialize(new { name }), Encoding.UTF8, "application/json"),
            };
            req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", session.Token);

            using var res = await _http.SendAsync(req, ct).ConfigureAwait(false);
            var text = await res.Content.ReadAsStringAsync().ConfigureAwait(false);
            if (res.StatusCode == HttpStatusCode.Unauthorized || res.StatusCode == HttpStatusCode.Forbidden)
                throw new DeviceAuthException(res.StatusCode, "Device token rejected.");
            if (!res.IsSuccessStatusCode) return null;

            using var doc = JsonDocument.Parse(text);
            if (!doc.RootElement.TryGetProperty("project", out var project) || project.ValueKind != JsonValueKind.Object)
                return null;

            var id = project.TryGetProperty("id", out var idEl) ? idEl.GetString() : null;
            var projectName = project.TryGetProperty("name", out var nameEl) ? nameEl.GetString() : null;
            if (string.IsNullOrEmpty(id) || string.IsNullOrEmpty(projectName)) return null;
            return new ProjectRef(id!, projectName!);
        }

        private static string TrimSlash(string url) => url.Trim().TrimEnd('/');
    }
}
