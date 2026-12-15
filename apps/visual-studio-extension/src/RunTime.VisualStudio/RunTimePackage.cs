using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.ComponentModel.Design;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Threading;
using System.Threading.Tasks;
using EnvDTE;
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
        public const string ClientVersion = "0.1.5";

        private static readonly TimeSpan SignInInfoBarDelay = TimeSpan.FromSeconds(2);
        private static readonly TimeSpan StatusRefreshInterval = TimeSpan.FromSeconds(15);
        private static readonly TimeSpan SummaryRefreshInterval = TimeSpan.FromMinutes(1);

        private DpapiSessionStore? _sessionStore;
        private InstallMarkerStore? _installMarker;
        private OwnerScopedQueue? _queue;
        private RuntimeApiClient? _api;
        private ActivityTracker? _tracker;
        private GitMilestoneTracker? _gitMilestones;
        private DeviceSession? _session;
        private readonly ProjectAssignmentCoordinator _projects = new ProjectAssignmentCoordinator();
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
        private DateTimeOffset? _summaryWatermarkUtc;
        private readonly ConcurrentDictionary<string, DateTimeOffset> _projectSummaryWatermarks =
            new ConcurrentDictionary<string, DateTimeOffset>(StringComparer.OrdinalIgnoreCase);
        private DateTimeOffset? _lastAckedEventUtc;
        private readonly ConcurrentDictionary<string, DateTimeOffset> _lastAckedByProject =
            new ConcurrentDictionary<string, DateTimeOffset>(StringComparer.OrdinalIgnoreCase);
        private DateTimeOffset _lastSummaryUtc = DateTimeOffset.MinValue;

        private string? _lastFilePath;
        private string? _currentProjectId;
        private string _currentProjectLabel = "Unassigned";

        internal static RunTimePackage? Instance { get; private set; }

        internal string? SolutionPath => _solutionPath;
        internal string? LastFilePath => _lastFilePath;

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

            _projects.SetOwner(_session?.ToOwnerKey());

            _tracker = new ActivityTracker(ev =>
            {
                var active = _session;
                if (active != null && _queue != null)
                {
                    _queue.Enqueue(active.ToOwnerKey(), ev);
                }
            });
            _gitMilestones = new GitMilestoneTracker(this);

            await JoinableTaskFactory.SwitchToMainThreadAsync(cancellationToken);

            if (await GetServiceAsync(typeof(DTE)) is DTE dte)
            {
                _gitMilestones.Start(dte);
            }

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

            if (_session != null)
            {
                _ = RefreshCatalogInBackgroundAsync(_session);
            }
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

        /// <summary>Enqueue a zero-minute git milestone for the repository that performed the operation.</summary>
        internal void EnqueueGitMilestone(string kind, string repoRoot, string tipOrCommitId)
        {
            var active = _session;
            if (active == null || _queue == null) return;
            var resolved = _projects.ResolveLocal(repoRoot, _solutionPath);
            var repoKey = resolved.GitRoot ?? resolved.RepoName ?? repoRoot;
            var ev = GitMilestones.BuildEvent(kind, repoKey, tipOrCommitId, resolved.ProjectId, DateTimeOffset.UtcNow);
            if (ev == null) return;
            _queue.Enqueue(active.ToOwnerKey(), ev);
            if (resolved.ProjectId == null && !string.IsNullOrWhiteSpace(resolved.RepoName))
            {
                EnsureProjectInBackground(resolved.RepoName!);
            }
        }

        internal void OnDocumentFocus(string? filePath)
        {
            if (ProjectResolver.IsIgnoredBuildPath(filePath)) return;
            _lastFilePath = filePath;
            ResolveCurrentProject(filePath);
        }

        /// <summary>
        /// Resolves the project for the active solution/file. When the git repo has no portal project yet,
        /// creates one by repo name in the background (same behavior as the VS Code extension).
        /// Non-Git folders remain Unassigned unless explicitly mapped or matched by server alias.
        /// </summary>
        private ResolvedProject ResolveCurrentProject(string? filePath)
        {
            var resolved = _projects.ResolveLocal(filePath, _solutionPath);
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

        private async Task RefreshCatalogInBackgroundAsync(DeviceSession session)
        {
            var api = _api;
            if (api == null) return;
            try
            {
                await _projects.RefreshCatalogAsync(
                    session.ToOwnerKey(),
                    ct => api.FetchProjectsAsync(session, ct),
                    ct => api.FetchProjectAliasesAsync(session, ct)).ConfigureAwait(false);
                ResolveCurrentProject(_lastFilePath);
            }
            catch (DeviceAuthException)
            {
                HandleUnauthorizedSession();
            }
            catch
            {
                // Offline or transient: next periodic refresh retries.
            }
        }

        private void EnsureProjectInBackground(string repoName)
        {
            var session = _session;
            var api = _api;
            if (session == null || api == null) return;

            var owner = session.ToOwnerKey();
            _ = Task.Run(async () =>
            {
                try
                {
                    var project = await _projects.EnsureProjectAsync(
                        owner,
                        repoName,
                        (name, ct) => api.EnsureProjectAsync(session, name, ct)).ConfigureAwait(false);
                    if (project != null)
                    {
                        ResolveCurrentProject(_lastFilePath);
                    }
                }
                catch (DeviceAuthException)
                {
                    HandleUnauthorizedSession();
                }
                catch
                {
                    // Handled by coordinator backoff; next activity retries after delay.
                }
            });
        }

        private void ResetOwnerState(OwnerKey? newOwner)
        {
            _projects.SetOwner(newOwner);
            _todaySeconds = 0;
            _todayProjects = new List<ProjectSummaryRow>();
            _summaryWatermarkUtc = null;
            _projectSummaryWatermarks.Clear();
            _lastAckedEventUtc = null;
            _lastAckedByProject.Clear();
            _lastSummaryUtc = DateTimeOffset.MinValue;
            _currentProjectId = null;
            _currentProjectLabel = "Unassigned";
        }

        private void HandleUnauthorizedSession()
        {
            // Pause sync, clear active token and project cache, keep owner-scoped queue for re-pair recovery.
            _sessionStore?.Clear();
            _session = null;
            ResetOwnerState(null);
            _ = ShowSignInInfoBarAsync();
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
                ResetOwnerState(session.ToOwnerKey());
                await RefreshCatalogInBackgroundAsync(session).ConfigureAwait(false);
                ResolveCurrentProject(_lastFilePath);
                await FlushAsync().ConfigureAwait(false);
                await RefreshStatusAsync(forceSummary: true).ConfigureAwait(false);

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
            ResetOwnerState(null);
        }

        /// <summary>Refreshes today's total from the portal (throttled) and updates the status bar line.</summary>
        private async Task RefreshStatusAsync(bool forceSummary = false)
        {
            try
            {
                var session = _session;
                if (session != null && _api != null)
                {
                    if (_projects.NeedsCatalogRefresh())
                    {
                        _ = RefreshCatalogInBackgroundAsync(session);
                    }

                    if (forceSummary || DateTimeOffset.UtcNow - _lastSummaryUtc >= SummaryRefreshInterval)
                    {
                        var owner = session.ToOwnerKey();
                        var preFetchAcked = _lastAckedEventUtc;
                        var preFetchByProj = new Dictionary<string, DateTimeOffset>(_lastAckedByProject, StringComparer.OrdinalIgnoreCase);

                        var summary = await _api.FetchTodaySummaryAsync(session).ConfigureAwait(false);
                        if (summary != null && Equals(owner, _session?.ToOwnerKey()))
                        {
                            _todaySeconds = summary.CodingSeconds;
                            _todayProjects = summary.Projects ?? new List<ProjectSummaryRow>();
                            _summaryWatermarkUtc = TodayWatermarkCalculator.ResolveEffectiveWatermark(
                                summary.LastEventAt,
                                summary.AsOf,
                                preFetchAcked);
                            _projectSummaryWatermarks.Clear();
                            foreach (var row in _todayProjects)
                            {
                                var k = ProjectKey(row.ProjectId);
                                preFetchByProj.TryGetValue(k, out var preProjAcked);
                                DateTimeOffset? preProjOpt = preProjAcked == default ? (DateTimeOffset?)null : preProjAcked;
                                var wm = TodayWatermarkCalculator.ResolveEffectiveWatermark(
                                    row.LastEventAt ?? summary.LastEventAt,
                                    summary.AsOf,
                                    preProjOpt ?? preFetchAcked);
                                if (wm.HasValue) _projectSummaryWatermarks[k] = wm.Value;
                            }
                            _lastSummaryUtc = DateTimeOffset.UtcNow;
                        }
                    }
                }
            }
            catch (DeviceAuthException)
            {
                HandleUnauthorizedSession();
            }
            catch
            {
                // Offline or transient: keep the last known total.
            }

            var current = _session;
            var pending = 0;
            IReadOnlyList<ActivityEvent> unsynced = Array.Empty<ActivityEvent>();
            if (current != null && _queue != null)
            {
                var owner = current.ToOwnerKey();
                pending = _queue.Depth(owner);
                unsynced = _queue.Peek(owner, ProtocolConstants.IngestBatchMax);
            }

            var nowUtc = DateTimeOffset.UtcNow;
            var trackerActive = _tracker?.IsActive == true;
            var liveEndUtc = _tracker?.LastActivityUtc ?? nowUtc;
            var activeForCurrent = trackerActive && SameProject(_tracker?.CurrentProjectId, _currentProjectId);

            var currentKey = ProjectKey(_currentProjectId);
            var serverProjSec = SumProjectSeconds(_todayProjects, _currentProjectId);
            DateTimeOffset? projWatermark = _projectSummaryWatermarks.TryGetValue(currentKey, out var pwm)
                ? pwm
                : _summaryWatermarkUtc;

            var unsyncedForProject = unsynced.Where(e => SameProject(e.ProjectId, _currentProjectId));
            var projectSeconds = TodayWatermarkCalculator.ComputeDisplayedProjectSeconds(
                serverProjSec,
                projWatermark,
                unsyncedForProject,
                activeForCurrent,
                activeForCurrent ? _tracker?.SessionStartedUtc : null,
                liveEndUtc);

            var totalSeconds = TodayWatermarkCalculator.ComputeDisplayedProjectSeconds(
                _todaySeconds,
                _summaryWatermarkUtc,
                unsynced,
                trackerActive,
                trackerActive ? _tracker?.SessionStartedUtc : null,
                liveEndUtc);

            if (totalSeconds < projectSeconds) totalSeconds = projectSeconds;

            var text = StatusBarText.Build(current != null, _currentProjectLabel, projectSeconds, totalSeconds, pending);

            await JoinableTaskFactory.SwitchToMainThreadAsync();
            _statusBar?.SetText(text);
        }

        private static string ProjectKey(string? projectId) => projectId ?? string.Empty;

        private static bool SameProject(string? a, string? b) =>
            a == null ? b == null : string.Equals(a, b, StringComparison.OrdinalIgnoreCase);

        /// <summary>Today's coding seconds for one project (null = unassigned events).</summary>
        private static int SumProjectSeconds(List<ProjectSummaryRow> rows, string? projectId)
        {
            int total = 0;
            foreach (var row in rows)
            {
                if (SameProject(row.ProjectId, projectId)) total += row.CodingSeconds;
            }
            return total;
        }

        private async Task FlushAsync()
        {
            _tracker?.CheckIdle(DateTimeOffset.UtcNow);
            var session = _session;
            if (session == null || _queue == null || _api == null) return;

            var owner = session.ToOwnerKey();
            var batch = _queue.Peek(owner);
            if (batch.Count == 0) return;

            try
            {
                var result = await OwnerScopedQueue.SendBatchWithIsolationAsync(
                    batch,
                    events => _api.IngestAsync(session, events),
                    ex => ex is IngestHttpException http && http.IsPermanentRejection).ConfigureAwait(false);

                if (result.Acked.Count > 0 || result.Rejected.Count > 0)
                {
                    bool sawStop = false;
                    foreach (var ev in batch)
                    {
                        if (!result.Acked.Contains(ev.Id)) continue;
                        if (ev.Type == "context_stop") sawStop = true;
                        if (DateTimeOffset.TryParse(ev.OccurredAt, out var at))
                        {
                            if (!_lastAckedEventUtc.HasValue || at > _lastAckedEventUtc.Value)
                                _lastAckedEventUtc = at;
                            var k = ProjectKey(ev.ProjectId);
                            _lastAckedByProject.AddOrUpdate(k, at, (_, existing) => at > existing ? at : existing);
                        }
                    }

                    var rejectedIds = new string[result.Rejected.Count];
                    for (int i = 0; i < result.Rejected.Count; i++) rejectedIds[i] = result.Rejected[i].Id;
                    _queue.CommitResults(owner, result.Acked, rejectedIds);

                    if (sawStop)
                    {
                        await RefreshStatusAsync(forceSummary: true).ConfigureAwait(false);
                    }
                }

                if (result.Error is DeviceAuthException)
                {
                    HandleUnauthorizedSession();
                }
            }
            catch (DeviceAuthException)
            {
                HandleUnauthorizedSession();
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
            ThreadHelper.ThrowIfNotOnUIThread();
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
            _lastFilePath = null;
            ResolveCurrentProject(null);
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
            _tracker?.StopAtLastActivity();
            ResolveCurrentProject(null);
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
                _gitMilestones?.Dispose();
                _tracker?.StopAtLastActivity();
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
