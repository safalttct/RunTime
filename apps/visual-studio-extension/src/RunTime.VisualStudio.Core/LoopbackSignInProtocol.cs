using System;
using System.Collections.Generic;
using System.Text;

namespace RunTime.VisualStudio.Core
{
    /// <summary>
    /// Shared URL builder and callback validator for browser-based loopback sign-in.
    /// Kept in Core so unit tests exercise the exact validation rules used by the VSIX.
    /// </summary>
    public static class LoopbackSignInProtocol
    {
        public const string CallbackPath = "/runtime-signin/";

        public static string BuildConnectUrl(
            string portalUrl,
            string label,
            string callback,
            string state,
            string clientVersion)
        {
            if (!TrustRules.IsTrustedPortalUrl(portalUrl))
                throw new InvalidOperationException("Untrusted RunTime portal URL.");

            var query = new StringBuilder();
            Append(query, "source", "editor");
            Append(query, "label", label);
            Append(query, "callback", callback);
            Append(query, "state", state);
            Append(query, "clientApp", ProtocolConstants.ClientAppVisualStudio);
            Append(query, "clientVersion", clientVersion);
            return $"{portalUrl.Trim().TrimEnd('/')}/extension/connect?{query}";
        }

        public static DeviceSession? ValidateCallback(
            string? path,
            Func<string, string?> getParam,
            string expectedState,
            out string? error)
        {
            error = null;
            if (!string.Equals(path, CallbackPath, StringComparison.Ordinal))
            {
                error = "Not found.";
                return null;
            }

            if (!string.Equals(getParam("state"), expectedState, StringComparison.Ordinal))
            {
                error = "This sign-in was not started from Visual Studio, or it has already been used.";
                return null;
            }

            string token = (getParam("token") ?? string.Empty).Trim();
            string supabaseUrl = (getParam("supabaseUrl") ?? string.Empty).Trim().TrimEnd('/');
            string teamId = (getParam("teamId") ?? string.Empty).Trim();
            string ownerUserId = (getParam("ownerUserId") ?? string.Empty).Trim();
            string deviceId = (getParam("deviceId") ?? string.Empty).Trim();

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

        private static void Append(StringBuilder query, string key, string value)
        {
            if (query.Length > 0) query.Append('&');
            query.Append(Uri.EscapeDataString(key)).Append('=').Append(Uri.EscapeDataString(value));
        }
    }
}
