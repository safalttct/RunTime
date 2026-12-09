using System;

namespace RunTime.VisualStudio
{
    /// <summary>IDs that must match RunTime.vsct (guidRunTimeCmdSet / cmdidSignIn / cmdidSignOut).</summary>
    internal static class CommandIds
    {
        public static readonly Guid CommandSet = new Guid("3f0c7d1e-9a2b-4c58-8e7f-1b6d4a9c2e53");
        public const int SignIn = 0x0100;
        public const int SignOut = 0x0101;
    }
}
