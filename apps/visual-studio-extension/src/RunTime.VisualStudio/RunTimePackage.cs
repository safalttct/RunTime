using System;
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
    [ProvideAutoLoad(VSConstants.UICONTEXT.NoSolution_string, PackageAutoLoadFlags.BackgroundLoad)]
    [ProvideAutoLoad(VSConstants.UICONTEXT.SolutionExists_string, PackageAutoLoadFlags.BackgroundLoad)]
    public sealed class RunTimePackage : AsyncPackage, IVsSolutionEvents, IVsDebuggerEvents
    {
        public const string PackageGuidString = "7c4e9b2a-8f31-4a5d-9c12-3f8b1e2d4a6c";

        private DpapiSessionStore? _sessionStore;
        private OwnerScopedQueue? _queue;
        private RuntimeApiClient? _api;
        private ActivityTracker? _tracker;
        private DeviceSession? _session;
        private ProjectResolver _resolver = new ProjectResolver();
        private string? _solutionPath;
        private Timer? _flushTimer;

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

            _flushTimer = new Timer(_ => _ = FlushAsync(), null, TimeSpan.FromSeconds(5), TimeSpan.FromSeconds(15));
        }

        internal void OnDocumentActivity(string? filePath, string? language, bool forceHeartbeat = false)
        {
            if (ProjectResolver.IsIgnoredBuildPath(filePath)) return;
            var resolved = _resolver.Resolve(filePath, _solutionPath);
            _tracker?.RecordActivity(resolved.ProjectId, language, DateTimeOffset.UtcNow, forceHeartbeat);
        }

        public async Task PairWithCodeAsync(string supabaseUrl, string code)
        {
            if (_api == null || _sessionStore == null) return;
            var label = $"Visual Studio @ {Environment.MachineName}";
            _session = await _api.PairCompleteAsync(supabaseUrl, code, label, "0.1.0").ConfigureAwait(false);
            _sessionStore.Save(_session);
            await FlushAsync().ConfigureAwait(false);
        }

        public void SignOut()
        {
            _sessionStore?.Clear();
            _session = null;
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
                _tracker?.StopContext(DateTimeOffset.UtcNow);
            }
            base.Dispose(disposing);
        }
    }
}
