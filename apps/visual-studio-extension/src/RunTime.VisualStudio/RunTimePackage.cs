using System;
using System.ComponentModel.Design;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;
using System.Threading.Tasks;
using Microsoft.VisualStudio;
using Microsoft.VisualStudio.Shell;
using Microsoft.VisualStudio.Shell.Interop;
using RunTime.VisualStudio.Core;
using Task = System.Threading.Tasks.Task;

namespace RunTime.VisualStudio
{
    [PackageRegistration(UseManagedResourcesOnly = true, AllowsBackgroundLoading = true)]
    [Guid(PackageGuidString)]
    [ProvideMenuResource("Menus.ctmenu", 1)]
    [ProvideAutoLoad(VSConstants.UICONTEXT.NoSolution_string, PackageAutoLoadFlags.BackgroundLoad)]
    [ProvideAutoLoad(VSConstants.UICONTEXT.SolutionExists_string, PackageAutoLoadFlags.BackgroundLoad)]
    public sealed class RunTimePackage : AsyncPackage, IVsSolutionEvents, IVsDebuggerEvents
    {
        public const string PackageGuidString = "7c4e9b2a-8f31-4a5d-9c12-3f8b1e2d4a6c";

        /// <summary>Version reported to the portal on sign-in. Keep in sync with source.extension.vsixmanifest.</summary>
        public const string ClientVersion = "0.1.2";

        private static readonly TimeSpan SignInInfoBarDelay = TimeSpan.FromSeconds(3);
        private static readonly TimeSpan StatusRefreshInterval = TimeSpan.FromSeconds(30);
        private static readonly TimeSpan SummaryRefreshInterval = TimeSpan.FromMinutes(1);

        private DpapiSessionStore? _sessionStore;
        private OwnerScopedQueue? _queue;
        private RuntimeApiClient? _api;
        private ActivityTracker? _tracker;
        private DeviceSession? _session;
        private ProjectResolver _resolver = new ProjectResolver();
        private string? _solutionPath;
        private Timer? _flushTimer;
        private Timer? _statusTimer;
        private int _signInInProgress;
        private IVsInfoBarUIElement? _signInInfoBar;
        private IVsStatusbar? _statusBar;
        private int _todaySeconds;
        private DateTimeOffset _lastSummaryUtc = DateTimeOffset.MinValue;

        internal static RunTimePackage? Instance { get; private set; }

        protected override async Task InitializeAsync(CancellationToken cancellationToken, IProgress<ServiceProgressData> progress)
        {
            Instance = this;
            var appDir = Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "RunTime",
                "VisualStudio");

            _sessionStore = new DpapiSessionStore(appDir);
            _queue = new OwnerScopedQueue(appDir);
            _api = new RuntimeApiClient();
            _session = _sessionStore.Load();

            _tracker = new ActivityTracker(ev =>
            {
                if (_session != null && _queue != null)
                {
                    _queue.Enqueue(_session.ToOwnerKey(), ev);
                }
            });

            await JoinableTaskFactory.SwitchToMainThreadAsync(cancellationToken);

            if (await GetServiceAsync(typeof(SVsSolution)) is IVsSolution solution)
            {
                solution.AdviseSolutionEvents(this, out _);
                solution.GetSolutionInfo(out _, out var slnFile, out _);
                _solutionPath = slnFile;
            }

            if (await GetServiceAsync(typeof(SVsShellDebugger)) is IVsDebugger debugger)
            {
                debugger.AdviseDebuggerEvents(this, out _);
            }

            if (await GetServiceAsync(typeof(IMenuCommandService)) is OleMenuCommandService menu)
            {
                menu.AddCommand(new OleMenuCommand((s, e) => _ = JoinableTaskFactory.RunAsync(SignInAsync),
                    new CommandID(CommandIds.CommandSet, CommandIds.SignIn)));
                menu.AddCommand(new OleMenuCommand((s, e) => _ = JoinableTaskFactory.RunAsync(SignOutAsync),
                    new CommandID(CommandIds.CommandSet, CommandIds.SignOut)));
            }

            _statusBar = await GetServiceAsync(typeof(SVsStatusbar)) as IVsStatusbar;

            _flushTimer = new Timer(_ => _ = FlushAsync(), null, TimeSpan.FromSeconds(5), TimeSpan.FromSeconds(15));
            _statusTimer = new Timer(_ => _ = RefreshStatusAsync(), null, TimeSpan.FromSeconds(2), StatusRefreshInterval);

            if (_session == null)
            {
                _ = ShowSignInInfoBarLaterAsync();
            }
        }

        internal void OnDocumentActivity(string? filePath, string? language, bool forceHeartbeat = false)
        {
            if (ProjectResolver.IsIgnoredBuildPath(filePath)) return;
            var resolved = _resolver.Resolve(filePath, _solutionPath);
            _tracker?.RecordActivity(resolved.ProjectId, language, DateTimeOffset.UtcNow, forceHeartbeat);
        }

        /// <summary>
        /// Opens the portal in the browser, waits for the loopback callback, then stores the device session.
        /// Runs from Tools &gt; RunTime &gt; Sign In or the sign-in info bar.
        /// </summary>
        internal async Task SignInAsync()
        {
            if (Interlocked.Exchange(ref _signInInProgress, 1) == 1) return;
            try
            {
                if (_sessionStore == null || _api == null) return;
                var label = $"Visual Studio @ {Environment.MachineName}";
                var portal = ProtocolConstants.DefaultPortalUrl;

                var session = await LoopbackSignIn.RunAsync(
                    portal,
                    label,
                    ClientVersion,
                    LoopbackSignIn.OpenInBrowser,
                    CancellationToken.None).ConfigureAwait(false);

                _session = session;
                _sessionStore.Save(session);
                _lastSummaryUtc = DateTimeOffset.MinValue;
                await FlushAsync().ConfigureAwait(false);
                await RefreshStatusAsync().ConfigureAwait(false);

                await JoinableTaskFactory.SwitchToMainThreadAsync();
                CloseSignInInfoBar();
                ShowMessage("RunTime is connected to Visual Studio. Coding time will sync in the background.", OLEMSGICON.OLEMSGICON_INFO);
            }
            catch (TimeoutException ex)
            {
                await JoinableTaskFactory.SwitchToMainThreadAsync();
                ShowMessage(ex.Message, OLEMSGICON.OLEMSGICON_WARNING);
            }
            catch (Exception ex)
            {
                await JoinableTaskFactory.SwitchToMainThreadAsync();
                ShowMessage($"RunTime sign-in failed: {ex.Message}", OLEMSGICON.OLEMSGICON_CRITICAL);
            }
            finally
            {
                Interlocked.Exchange(ref _signInInProgress, 0);
            }
        }

        internal async Task SignOutAsync()
        {
            SignOut();
            await RefreshStatusAsync().ConfigureAwait(false);
            await JoinableTaskFactory.SwitchToMainThreadAsync();
            ShowMessage("RunTime is signed out. Coding time will not sync until you sign in again.", OLEMSGICON.OLEMSGICON_INFO);
        }

        public void SignOut()
        {
            _sessionStore?.Clear();
            _session = null;
            _todaySeconds = 0;
            _lastSummaryUtc = DateTimeOffset.MinValue;
        }

        /// <summary>Refreshes today's total from the portal (throttled) and updates the status bar line.</summary>
        private async Task RefreshStatusAsync()
        {
            try
            {
                var session = _session;
                if (session != null && _api != null &&
                    DateTimeOffset.UtcNow - _lastSummaryUtc >= SummaryRefreshInterval)
                {
                    var summary = await _api.FetchTodaySummaryAsync(session).ConfigureAwait(false);
                    if (summary != null)
                    {
                        _todaySeconds = summary.CodingSeconds;
                        _lastSummaryUtc = DateTimeOffset.UtcNow;
                    }
                }
            }
            catch (DeviceAuthException)
            {
                // Token revoked or expired: pause sync and show the signed-out line.
                _sessionStore?.Clear();
                _session = null;
                _todaySeconds = 0;
            }
            catch
            {
                // Offline or transient: keep the last known total.
            }

            var current = _session;
            var pending = 0;
            if (current != null && _queue != null)
            {
                pending = _queue.Depth(current.ToOwnerKey());
            }
            var text = StatusBarText.Build(current != null, _todaySeconds, pending);

            await JoinableTaskFactory.SwitchToMainThreadAsync();
            _statusBar?.SetText(text);
        }

        private async Task FlushAsync()
        {
            _tracker?.CheckIdle(DateTimeOffset.UtcNow);
            if (_session == null || _queue == null || _api == null) return;

            var owner = _session.ToOwnerKey();
            var batch = _queue.Peek(owner);
            if (batch.Count == 0) return;

            try
            {
                var result = await OwnerScopedQueue.SendBatchWithIsolationAsync(
                    batch,
                    events => _api.IngestAsync(_session, events),
                    ex => ex is IngestHttpException http && http.IsPermanentRejection).ConfigureAwait(false);

                if (result.Acked.Count > 0 || result.Rejected.Count > 0)
                {
                    var rejectedIds = new string[result.Rejected.Count];
                    for (int i = 0; i < result.Rejected.Count; i++) rejectedIds[i] = result.Rejected[i].Id;
                    _queue.CommitResults(owner, result.Acked, rejectedIds);
                }

                if (result.Error is DeviceAuthException)
                {
                    // Pause sync, clear active token, keep owner-scoped queue for re-pair recovery.
                    _sessionStore?.Clear();
                    _session = null;
                }
            }
            catch (DeviceAuthException)
            {
                _sessionStore?.Clear();
                _session = null;
            }
            catch
            {
                // Transient error; next timer tick retries with persisted queue intact.
            }
        }

        private async Task ShowSignInInfoBarLaterAsync()
        {
            try
            {
                // Give the main window time to finish creating its info bar host.
                await Task.Delay(SignInInfoBarDelay).ConfigureAwait(false);
                await ShowSignInInfoBarAsync().ConfigureAwait(false);
            }
            catch
            {
                // Non-essential UI; sign-in is still available from the Tools menu.
            }
        }

        private async Task ShowSignInInfoBarAsync()
        {
            await JoinableTaskFactory.SwitchToMainThreadAsync();
            if (_session != null || _signInInfoBar != null) return;

            if (await GetServiceAsync(typeof(SVsShell)) is not IVsShell shell) return;
            if (ErrorHandler.Failed(shell.GetProperty((int)__VSSPROPID7.VSSPROPID_MainWindowInfoBarHost, out var hostObj))) return;
            if (hostObj is not IVsInfoBarHost host) return;

            if (await GetServiceAsync(typeof(SVsInfoBarUIFactory)) is not IVsInfoBarUIFactory factory) return;

            var model = new InfoBarModel(
                new IVsInfoBarTextSpan[]
                {
                    new InfoBarTextSpan("RunTime is not signed in, so your coding time is not being tracked yet. "),
                },
                new IVsInfoBarActionItem[]
                {
                    new InfoBarButton("Sign in"),
                },
                isCloseButtonVisible: true);

            var element = factory.CreateInfoBar(model);
            element.Advise(new SignInInfoBarEvents(this), out _);
            host.AddInfoBar(element);
            _signInInfoBar = element;
        }

        private void CloseSignInInfoBar()
        {
            var bar = _signInInfoBar;
            _signInInfoBar = null;
            try
            {
                bar?.Close();
            }
            catch (Exception)
            {
                // Info bar may already be closed by the user.
            }
        }

        internal void OnSignInInfoBarClosed()
        {
            _signInInfoBar = null;
        }

        internal void OnSignInInfoBarActionClicked()
        {
            _ = JoinableTaskFactory.RunAsync(SignInAsync);
        }

        private void ShowMessage(string text, OLEMSGICON icon)
        {
            VsShellUtilities.ShowMessageBox(
                this,
                text,
                "RunTime",
                icon,
                OLEMSGBUTTON.OLEMSGBUTTON_OK,
                OLEMSGDEFBUTTON.OLEMSGDEFBUTTON_FIRST);
        }

        public int OnAfterOpenSolution(object pUnkReserved, int fNewSolution) => VSConstants.S_OK;
        public int OnAfterCloseSolution(object pUnkReserved)
        {
            _solutionPath = null;
            _tracker?.StopContext(DateTimeOffset.UtcNow);
            return VSConstants.S_OK;
        }
        public int OnAfterOpenProject(IVsHierarchy pHierarchy, int fAdded) => VSConstants.S_OK;
        public int OnQueryCloseProject(IVsHierarchy pHierarchy, int fRemoving, ref int pfCancel) => VSConstants.S_OK;
        public int OnBeforeCloseProject(IVsHierarchy pHierarchy, int fRemoved) => VSConstants.S_OK;
        public int OnAfterLoadProject(IVsHierarchy pStubHierarchy, IVsHierarchy pRealHierarchy) => VSConstants.S_OK;
        public int OnQueryUnloadProject(IVsHierarchy pRealHierarchy, ref int pfCancel) => VSConstants.S_OK;
        public int OnBeforeUnloadProject(IVsHierarchy pRealHierarchy, IVsHierarchy pStubHierarchy) => VSConstants.S_OK;
        public int OnQueryCloseSolution(object pUnkReserved, ref int pfCancel) => VSConstants.S_OK;
        public int OnBeforeCloseSolution(object pUnkReserved) => VSConstants.S_OK;

        public int OnModeChange(DBGMODE dbgmodeNew)
        {
            if (dbgmodeNew == DBGMODE.DBGMODE_Run || dbgmodeNew == DBGMODE.DBGMODE_Design)
            {
                OnDocumentActivity(_solutionPath, "debugging", forceHeartbeat: true);
            }
            return VSConstants.S_OK;
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing)
            {
                _flushTimer?.Dispose();
                _statusTimer?.Dispose();
                _tracker?.StopContext(DateTimeOffset.UtcNow);
            }
            base.Dispose(disposing);
        }
    }

    /// <summary>Receives info bar clicks and close events for the sign-in prompt.</summary>
    internal sealed class SignInInfoBarEvents : IVsInfoBarUIEvents
    {
        private readonly RunTimePackage _package;

        public SignInInfoBarEvents(RunTimePackage package)
        {
            _package = package;
        }

        public void OnClosed(IVsInfoBarUIElement infoBarUIElement)
        {
            _package.OnSignInInfoBarClosed();
        }

        public void OnActionItemClicked(IVsInfoBarUIElement infoBarUIElement, IVsInfoBarActionItem actionItem)
        {
            _package.OnSignInInfoBarActionClicked();
        }
    }
}
