using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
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
        public const string VsixId = "RunTime.VisualStudio.7c4e9b2a-8f31-4a5d-9c12-3f8b1e2d4a6c";

        /// <summary>Version reported to the portal on sign-in. Keep in sync with source.extension.vsixmanifest.</summary>
        public const string ClientVersion = "0.1.4";

        private static readonly TimeSpan SignInInfoBarDelay = TimeSpan.FromSeconds(2);
        private static readonly TimeSpan StatusRefreshInterval = TimeSpan.FromSeconds(30);
        private static readonly TimeSpan SummaryRefreshInterval = TimeSpan.FromMinutes(1);
        private static readonly TimeSpan EnsureRetryInterval = TimeSpan.FromSeconds(60);

        private DpapiSessionStore? _sessionStore;
        private InstallMarkerStore? _installMarker;
        private OwnerScopedQueue? _queue;
        private RuntimeApiClient? _api;
        private ActivityTracker? _tracker;
        private DeviceSession? _session;
        private ProjectResolver _resolver = new ProjectResolver();
        private IVsSolution? _solutionService;
        private string? _solutionPath;
        private Timer? _flushTimer;
        private Timer? _statusTimer;
        private int _signInInProgress;
        private bool _fallbackPromptShown;
        private IVsInfoBarUIElement? _signInInfoBar;
        private IVsStatusbar? _statusBar;
        private int _todaySeconds;
        private List<ProjectSummaryRow> _todayProjects = new List<ProjectSummaryRow>();
        private DateTimeOffset _lastSummaryUtc = DateTimeOffset.MinValue;

        // Repo name -> team project (found or created via POST /projects, same as the VS Code extension).
        private readonly ConcurrentDictionary<string, ProjectRef> _projectsByRepo =
            new ConcurrentDictionary<string, ProjectRef>(StringComparer.OrdinalIgnoreCase);
        // Last attempt per repo name, so a failing or offline portal is not hit on every keystroke.
        private readonly ConcurrentDictionary<string, DateTimeOffset> _ensureAttempts =
            new ConcurrentDictionary<string, DateTimeOffset>(StringComparer.OrdinalIgnoreCase);
        private string? _lastFilePath;
        private string? _currentProjectId;
        private string _currentProjectLabel = "Unassigned";

        internal static RunTimePackage? Instance { get; private set; }

        protected override async Task InitializeAsync(CancellationToken cancellationToken, IProgress<ServiceProgressData> progress)
        {
            Instance = this;
            var appDir = Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "RunTime",
                "VisualStudio");

            _sessionStore = new DpapiSessionStore(appDir);
            _installMarker = new InstallMarkerStore(appDir);
            _queue = new OwnerScopedQueue(appDir);
            _api = new RuntimeApiClient();
            _session = _sessionStore.Load();

            // Match VS Code / Cursor behavior: uninstall + reinstall forces Sign In,
            // while an in-place VSIX update (higher version) preserves the active login.
            var installDir = Path.GetDirectoryName(typeof(RunTimePackage).Assembly.Location) ?? string.Empty;
            if (_installMarker.ShouldForceResignIn(_session != null, ClientVersion, installDir))
            {
                _sessionStore.Clear();
                _session = null;
            }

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
                _solutionService = solution;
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
            ResolveCurrentProject(null);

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
            _lastFilePath = filePath;
            var resolved = ResolveCurrentProject(filePath);
            _tracker?.RecordActivity(resolved.ProjectId, language, DateTimeOffset.UtcNow, forceHeartbeat);
        }

        /// <summary>
        /// Resolves the project for the active solution/file. When the git repo has no portal project yet,
        /// creates one by repo name in the background (same behavior as the VS Code extension).
        /// </summary>
        private ResolvedProject ResolveCurrentProject(string? filePath)
        {
            var resolved = _resolver.Resolve(filePath, _solutionPath);
            if (resolved.ProjectId == null && !string.IsNullOrWhiteSpace(resolved.RepoName))
            {
                EnsureProjectInBackground(resolved.RepoName!);
            }

            var projectId = resolved.ProjectId;
            var label = projectId != null ? resolved.Label : "Unassigned";
            bool changed = !string.Equals(projectId, _currentProjectId, StringComparison.OrdinalIgnoreCase)
                || !string.Equals(label, _currentProjectLabel, StringComparison.Ordinal);
            _currentProjectId = projectId;
            _currentProjectLabel = label;
            if (changed)
            {
                _ = RefreshStatusAsync();
            }
            return resolved;
        }

        private void EnsureProjectInBackground(string repoName)
        {
            var session = _session;
            var api = _api;
            var key = repoName.Trim();
            if (session == null || api == null || key.Length == 0) return;
            if (_projectsByRepo.ContainsKey(key)) return;

            var now = DateTimeOffset.UtcNow;
            if (_ensureAttempts.TryGetValue(key, out var lastAttempt) && now - lastAttempt < EnsureRetryInterval) return;
            _ensureAttempts[key] = now;

            _ = Task.Run(async () =>
            {
                try
                {
                    var project = await api.EnsureProjectAsync(session, key).ConfigureAwait(false);
                    if (project == null) return;

                    _projectsByRepo[key] = project;
                    RebuildResolver();
                    // Re-resolve so the status bar and the next events use the new project.
                    ResolveCurrentProject(_lastFilePath);
                }
                catch (DeviceAuthException)
                {
                    _sessionStore?.Clear();
                    _session = null;
                    _todayProjects = new List<ProjectSummaryRow>();
                    _ = ShowSignInInfoBarAsync();
                }
                catch
                {
                    // Offline or transient: retried after EnsureRetryInterval on later activity.
                }
            });
        }

        private void RebuildResolver()
        {
            var projects = new List<(string Id, string Name)>();
            foreach (var entry in _projectsByRepo)
            {
                projects.Add((entry.Value.Id, entry.Value.Name));
            }
            _resolver = new ProjectResolver(projects: projects);
        }

        private void ResetProjectCache()
        {
            _projectsByRepo.Clear();
            _ensureAttempts.Clear();
            _todayProjects = new List<ProjectSummaryRow>();
            RebuildResolver();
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
                ResetProjectCache();
                ResolveCurrentProject(_lastFilePath);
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
            ResetProjectCache();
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
                        _todayProjects = summary.Projects ?? new List<ProjectSummaryRow>();
                        _lastSummaryUtc = DateTimeOffset.UtcNow;
                    }
                }
            }
            catch (DeviceAuthException)
            {
                // Token revoked or expired: pause sync, show the signed-out line, and prompt Sign In.
                _sessionStore?.Clear();
                _session = null;
                _todaySeconds = 0;
                _todayProjects = new List<ProjectSummaryRow>();
                _ = ShowSignInInfoBarAsync();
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
            var projectSeconds = SumProjectSeconds(_todayProjects, _currentProjectId);
            var text = StatusBarText.Build(current != null, _currentProjectLabel, projectSeconds, _todaySeconds, pending);

            await JoinableTaskFactory.SwitchToMainThreadAsync();
            _statusBar?.SetText(text);
        }

        /// <summary>Today's coding seconds for one project (null = unassigned events).</summary>
        private static int SumProjectSeconds(List<ProjectSummaryRow> rows, string? projectId)
        {
            int total = 0;
            foreach (var row in rows)
            {
                bool match = projectId == null
                    ? row.ProjectId == null
                    : string.Equals(row.ProjectId, projectId, StringComparison.OrdinalIgnoreCase);
                if (match) total += row.CodingSeconds;
            }
            return total;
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
                    _ = ShowSignInInfoBarAsync();
                }
            }
            catch (DeviceAuthException)
            {
                _sessionStore?.Clear();
                _session = null;
                _ = ShowSignInInfoBarAsync();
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
                // Retry a couple of times so the banner still attaches if VS opens to the Start Window first.
                int[] delaysMs = { (int)SignInInfoBarDelay.TotalMilliseconds, 4000, 6000 };
                foreach (var delayMs in delaysMs)
                {
                    await Task.Delay(delayMs).ConfigureAwait(false);
                    if (_session != null || _signInInfoBar != null) return;
                    if (await ShowSignInInfoBarAsync().ConfigureAwait(false)) return;
                }

                // Fallback if the InfoBar host never became available.
                await PromptFallbackSignInDialogAsync().ConfigureAwait(false);
            }
            catch
            {
                // Non-essential UI; sign-in is still available from the Tools menu.
            }
        }

        private async Task<bool> ShowSignInInfoBarAsync()
        {
            await JoinableTaskFactory.SwitchToMainThreadAsync();
            if (_session != null || _signInInfoBar != null) return true;

            if (await GetServiceAsync(typeof(SVsShell)) is not IVsShell shell) return false;
            if (ErrorHandler.Failed(shell.GetProperty((int)__VSSPROPID7.VSSPROPID_MainWindowInfoBarHost, out var hostObj))) return false;
            if (hostObj is not IVsInfoBarHost host) return false;

            if (await GetServiceAsync(typeof(SVsInfoBarUIFactory)) is not IVsInfoBarUIFactory factory) return false;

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
            return true;
        }

        private async Task PromptFallbackSignInDialogAsync()
        {
            await JoinableTaskFactory.SwitchToMainThreadAsync();
            if (_session != null || _signInInfoBar != null || _fallbackPromptShown) return;
            _fallbackPromptShown = true;

            var result = VsShellUtilities.ShowMessageBox(
                this,
                "RunTime needs Sign In to start tracking coding time in Visual Studio. Open your browser to sign in now?",
                "RunTime",
                OLEMSGICON.OLEMSGICON_INFO,
                OLEMSGBUTTON.OLEMSGBUTTON_YESNO,
                OLEMSGDEFBUTTON.OLEMSGDEFBUTTON_FIRST);

            if (result == (int)VSConstants.MessageBoxResult.IDYES)
            {
                _ = JoinableTaskFactory.RunAsync(SignInAsync);
            }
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

        public int OnAfterOpenSolution(object pUnkReserved, int fNewSolution)
        {
            ThreadHelper.ThrowIfNotOnUIThread();
            if (_solutionService != null)
            {
                _solutionService.GetSolutionInfo(out _, out var slnFile, out _);
                _solutionPath = slnFile;
            }
            ResolveCurrentProject(_lastFilePath);
            if (_session == null && _signInInfoBar == null)
            {
                _ = ShowSignInInfoBarAsync();
            }
            return VSConstants.S_OK;
        }
        public int OnAfterCloseSolution(object pUnkReserved)
        {
            _solutionPath = null;
            _lastFilePath = null;
            ResolveCurrentProject(null);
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
                TryClearSessionIfPendingUninstall();
            }
            base.Dispose(disposing);
        }

        private void TryClearSessionIfPendingUninstall()
        {
            try
            {
                // If the user clicked Uninstall in Extension Manager, VS marks this install folder
                // or schedules VSIX removal before closing. Clear session + marker so the next install prompts Sign In.
                var installDir = Path.GetDirectoryName(typeof(RunTimePackage).Assembly.Location);
                if (!string.IsNullOrEmpty(installDir))
                {
                    var parent = Path.GetDirectoryName(installDir);
                    if (!string.IsNullOrEmpty(parent))
                    {
                        var deleteme = installDir + ".deleteme";
                        if (File.Exists(deleteme) || File.Exists(Path.Combine(installDir, "extension.vsixmanifest.deleteme")))
                        {
                            _sessionStore?.Clear();
                            _installMarker?.Clear();
                        }
                    }
                }
            }
            catch
            {
                // Best-effort cleanup on shutdown.
            }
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
