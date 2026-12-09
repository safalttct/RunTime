using System;
using System.Diagnostics;
using System.Net;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using RunTime.VisualStudio.Core;

namespace RunTime.VisualStudio
{
    /// <summary>
    /// Browser sign-in for Visual Studio. Starts a one-shot listener on 127.0.0.1 with a random port,
    /// opens the portal's /extension/connect page with a single-use state, and accepts only the
    /// callback that echoes that state. The listener is closed as soon as the callback arrives or
    /// the sign-in times out.
    /// </summary>
    internal static class LoopbackSignIn
    {
        public const string CallbackPath = "/runtime-signin/";
        public static readonly TimeSpan Timeout = TimeSpan.FromMinutes(5);

        public static async Task<DeviceSession> RunAsync(
            string portalUrl,
            string label,
            string clientVersion,
            Action<string> openBrowser,
            CancellationToken ct)
        {
            if (!TrustRules.IsTrustedPortalUrl(portalUrl))
                throw new InvalidOperationException("Untrusted RunTime portal URL.");

            int port = GetFreeLoopbackPort();
            string state = CreateState();
            string callback = $"http://127.0.0.1:{port}{CallbackPath}";
            string connectUrl = BuildConnectUrl(portalUrl, label, callback, state, clientVersion);

            using var listener = new HttpListener();
            listener.Prefixes.Add(callback);
            listener.Start();

            using var timeoutCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
            timeoutCts.CancelAfter(Timeout);
            using var stopOnCancel = timeoutCts.Token.Register(() =>
            {
                try { listener.Stop(); } catch (Exception) { /* already stopped */ }
            });

            openBrowser(connectUrl);

            while (true)
            {
                HttpListenerContext context;
                try
                {
                    context = await listener.GetContextAsync().ConfigureAwait(false);
                }
                catch (Exception) when (timeoutCts.IsCancellationRequested)
                {
                    throw new TimeoutException("Sign-in was cancelled or timed out. Start Sign In again from the RunTime menu.");
                }

                var session = TryReadCallback(context.Request, state, out string? error);
                await WriteResponseAsync(context.Response, session != null, error).ConfigureAwait(false);
                if (session != null) return session;
            }
        }

        internal static string BuildConnectUrl(string portalUrl, string label, string callback, string state, string clientVersion)
        {
            var query = new StringBuilder();
            Append(query, "source", "editor");
            Append(query, "label", label);
            Append(query, "callback", callback);
            Append(query, "state", state);
            Append(query, "clientApp", ProtocolConstants.ClientAppVisualStudio);
            Append(query, "clientVersion", clientVersion);
            return $"{portalUrl.Trim().TrimEnd('/')}/extension/connect?{query}";
        }

        internal static void OpenInBrowser(string url)
        {
            Process.Start(new ProcessStartInfo(url) { UseShellExecute = true });
        }

        internal static DeviceSession? TryReadCallback(HttpListenerRequest request, string expectedState, out string? error)
        {
            error = null;
            if (!string.Equals(request.Url?.AbsolutePath, CallbackPath, StringComparison.Ordinal))
            {
                error = "Not found.";
                return null;
            }

            var query = request.QueryString;
            if (!string.Equals(query["state"], expectedState, StringComparison.Ordinal))
            {
                error = "This sign-in was not started from Visual Studio, or it has already been used.";
                return null;
            }

            string token = (query["token"] ?? string.Empty).Trim();
            string supabaseUrl = (query["supabaseUrl"] ?? string.Empty).Trim().TrimEnd('/');
            string teamId = (query["teamId"] ?? string.Empty).Trim();
            string ownerUserId = (query["ownerUserId"] ?? string.Empty).Trim();
            string deviceId = (query["deviceId"] ?? string.Empty).Trim();

            if (token.Length == 0)
            {
                error = "Sign-in response was missing the device token.";
                return null;
            }
            if (!TrustRules.IsTrustedSupabaseUrl(supabaseUrl))
            {
                error = "Sign-in response pointed to an untrusted Supabase host. Sign-in was refused.";
                return null;
            }
            if (teamId.Length == 0 || ownerUserId.Length == 0)
            {
                error = "Sign-in response was missing team or user details.";
                return null;
            }

            return new DeviceSession
            {
                DeviceId = deviceId,
                Token = token,
                TeamId = teamId,
                OwnerUserId = ownerUserId,
                SupabaseUrl = supabaseUrl,
            };
        }

        private static async Task WriteResponseAsync(HttpListenerResponse response, bool ok, string? error)
        {
            string body = ok
                ? "<!doctype html><html><head><meta charset=\"utf-8\"><title>RunTime</title></head>"
                  + "<body style=\"font-family:Segoe UI,sans-serif;padding:32px\">"
                  + "<h2>RunTime is connected to Visual Studio</h2>"
                  + "<p>You can close this tab and return to Visual Studio.</p></body></html>"
                : "<!doctype html><html><head><meta charset=\"utf-8\"><title>RunTime</title></head>"
                  + "<body style=\"font-family:Segoe UI,sans-serif;padding:32px\">"
                  + "<h2>RunTime could not connect</h2><p>" + HtmlEncode(error ?? "Unknown error.") + "</p></body></html>";

            byte[] bytes = Encoding.UTF8.GetBytes(body);
            response.StatusCode = ok ? 200 : 400;
            response.ContentType = "text/html; charset=utf-8";
            response.Headers["Cache-Control"] = "no-store";
            response.ContentLength64 = bytes.Length;
            try
            {
                await response.OutputStream.WriteAsync(bytes, 0, bytes.Length).ConfigureAwait(false);
            }
            finally
            {
                response.Close();
            }
        }

        private static string HtmlEncode(string text)
        {
            return text
                .Replace("&", "&amp;")
                .Replace("<", "&lt;")
                .Replace(">", "&gt;")
                .Replace("\"", "&quot;");
        }

        private static void Append(StringBuilder query, string key, string value)
        {
            if (query.Length > 0) query.Append('&');
            query.Append(Uri.EscapeDataString(key)).Append('=').Append(Uri.EscapeDataString(value));
        }

        private static int GetFreeLoopbackPort()
        {
            var probe = new TcpListener(IPAddress.Loopback, 0);
            probe.Start();
            try
            {
                return ((IPEndPoint)probe.LocalEndpoint).Port;
            }
            finally
            {
                probe.Stop();
            }
        }

        private static string CreateState()
        {
            var bytes = new byte[32];
            using (var rng = RandomNumberGenerator.Create())
            {
                rng.GetBytes(bytes);
            }
            return Convert.ToBase64String(bytes).TrimEnd('=').Replace('+', '-').Replace('/', '_');
        }
    }
}
