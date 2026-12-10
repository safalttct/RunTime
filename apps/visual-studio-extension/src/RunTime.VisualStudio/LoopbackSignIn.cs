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
            return LoopbackSignInProtocol.BuildConnectUrl(portalUrl, label, callback, state, clientVersion);
        }

        internal static void OpenInBrowser(string url)
        {
            Process.Start(new ProcessStartInfo(url) { UseShellExecute = true });
        }

        internal static DeviceSession? TryReadCallback(HttpListenerRequest request, string expectedState, out string? error)
        {
            return LoopbackSignInProtocol.ValidateCallback(
                request.Url?.AbsolutePath,
                key => request.QueryString[key],
                expectedState,
                out error);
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
