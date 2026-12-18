import { ChangeDetectionStrategy, Component, OnInit, computed, inject, signal } from '@angular/core';
import { ActivatedRoute, RouterLink } from '@angular/router';
import {
  LucideCheck,
  LucideCircleExclamationPoint,
  LucideLoaderCircle,
} from '@lucide/angular';
import { AuthService } from '../../core/auth/auth.service';
import { readAppConfig } from '../../core/config/app-config';
import { AuthLayout } from '../../shared/layout/auth-layout';
import { BrandLogo } from '../../shared/ui/brand-logo';
import { ButtonDirective } from '../../shared/ui/button.directive';
import { GlassCard } from '../../shared/ui/glass-card';

type ConnectStatus = 'working' | 'connected' | 'error';
type ConnectTarget = 'chrome' | 'editor' | 'loopback';

type LoopbackClientApp =
  | 'visual_studio'
  | 'android_studio'
  | 'vscode'
  | 'cursor'
  | 'antigravity'
  | 'vscode_compatible'
  | string;

function parseLoopbackClientApp(raw: string | null): LoopbackClientApp {
  const trimmed = raw?.trim().toLowerCase() ?? '';
  if (!trimmed) return 'visual_studio';
  if (/^[a-z0-9_]{1,32}$/.test(trimmed)) return trimmed;
  return 'visual_studio';
}

function displayNameForClientApp(clientApp: LoopbackClientApp): string {
  switch (clientApp) {
    case 'android_studio':
      return 'Android Studio';
    case 'visual_studio':
      return 'Visual Studio';
    case 'cursor':
      return 'Cursor';
    case 'antigravity':
      return 'Antigravity';
    case 'vscode':
      return 'VS Code';
    case 'vscode_compatible':
      return 'Editor';
    default:
      return 'Editor';
  }
}

function isIdeLoopbackApp(clientApp: LoopbackClientApp): boolean {
  return clientApp === 'visual_studio' || clientApp === 'android_studio';
}

/**
 * Returns the version the IDE reported, or null when it is missing or malformed.
 * Never substitute the portal's published version: that would record a version the device may not have.
 */
function parseSafeClientVersion(raw: string | null): string | null {
  const v = raw?.trim() ?? '';
  return /^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$/.test(v) ? v : null;
}

/**
 * Visual Studio sign-in calls back to a loopback listener on the user's own machine.
 * Only the exact 127.0.0.1 shape is accepted so the token can never be sent elsewhere.
 */
function parseLoopbackCallback(value: string): string | null {
  const match = /^http:\/\/127\.0\.0\.1:(\d{4,5})\/runtime-signin\/$/.exec(value);
  if (!match) {
    return null;
  }
  const port = Number(match[1]);
  return port >= 1024 && port <= 65535 ? value : null;
}

interface ChromeRuntime {
  sendMessage: (
    extensionId: string,
    message: unknown,
    callback?: (response: unknown) => void,
  ) => void;
  lastError?: { message?: string };
}

function chromeRuntime(): ChromeRuntime | null {
  const chromeApi = (window as unknown as { chrome?: { runtime?: ChromeRuntime } }).chrome;
  return chromeApi?.runtime ?? null;
}

function isChromeExtensionId(value: string): boolean {
  return /^[a-p]{32}$/i.test(value);
}

function isSafeUriScheme(value: string): boolean {
  return /^(vscode|cursor|[a-z][a-z0-9+.-]*)$/i.test(value);
}

function isSafeExtensionId(value: string): boolean {
  return /^[a-z0-9][a-z0-9._-]*\.[a-z0-9][a-z0-9._-]*$/i.test(value);
}

@Component({
  selector: 'app-extension-connect',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    AuthLayout,
    BrandLogo,
    ButtonDirective,
    GlassCard,
    LucideCheck,
    LucideCircleExclamationPoint,
    LucideLoaderCircle,
    RouterLink,
  ],
  templateUrl: './extension-connect.html',
})
export class ExtensionConnectPage implements OnInit {
  private readonly auth = inject(AuthService);
  private readonly route = inject(ActivatedRoute);

  protected readonly status = signal<ConnectStatus>('working');
  protected readonly message = signal('Connecting your extension…');
  protected readonly target = signal<ConnectTarget>('chrome');
  protected readonly eyebrow = signal('Extension');
  protected readonly title = signal('Connect Runtime');
  /** Role-aware authenticated landing route: member -> /app, admin -> /admin. */
  protected readonly dashboardPath = computed(() =>
    this.auth.homePathForRole(this.auth.membership()?.role),
  );
  private lastEditorCallback: string | null = null;
  private loopbackCallback: string | null = null;
  private loopbackApp: LoopbackClientApp = 'visual_studio';
  private connectStarted = false;

  async ngOnInit(): Promise<void> {
    await this.auth.whenReady();
    this.detectTarget();
    await this.connect();
  }

  protected async retry(): Promise<void> {
    this.status.set('working');
    this.lastEditorCallback = null;
    this.connectStarted = false;
    this.detectTarget();
    this.message.set(
      this.target() === 'loopback'
        ? `Connecting ${displayNameForClientApp(this.loopbackApp)}…`
        : this.target() === 'editor'
          ? 'Connecting your editor…'
          : 'Connecting your Chrome extension…',
    );
    await this.connect();
  }

  private detectTarget(): void {
    const source = this.route.snapshot.queryParamMap.get('source')?.trim() || 'meet';
    const uriScheme = this.route.snapshot.queryParamMap.get('uriScheme')?.trim() || '';
    const extensionId = this.route.snapshot.queryParamMap.get('extensionId')?.trim() || '';
    const chromeExt = this.route.snapshot.queryParamMap.get('ext')?.trim() || '';
    const callback = parseLoopbackCallback(
      this.route.snapshot.queryParamMap.get('callback')?.trim() ?? '',
    );

    if (source === 'editor' && callback) {
      this.loopbackCallback = callback;
      this.loopbackApp = parseLoopbackClientApp(this.route.snapshot.queryParamMap.get('clientApp'));
      this.target.set('loopback');
      const ideName = displayNameForClientApp(this.loopbackApp);
      if (this.loopbackApp === 'android_studio') {
        this.eyebrow.set('Android Studio plugin');
      } else if (this.loopbackApp === 'visual_studio') {
        this.eyebrow.set('Visual Studio extension');
      } else {
        this.eyebrow.set('Editor extension');
      }
      this.title.set(`Connect Runtime to ${ideName}`);
      this.message.set(`Connecting ${ideName}…`);
      return;
    }

    if (source === 'editor' || (uriScheme && extensionId)) {
      this.target.set('editor');
      this.eyebrow.set('Editor extension');
      this.title.set('Connect Runtime to Cursor / VS Code');
      this.message.set('Connecting your editor…');
      return;
    }

    this.target.set('chrome');
    this.eyebrow.set('Chrome extension');
    this.title.set('Connect RunTime');
    this.message.set('Connecting your Chrome extension…');
    void chromeExt;
  }

  private async connect(): Promise<void> {
    if (this.connectStarted) {
      return;
    }
    this.connectStarted = true;
    if (this.target() === 'loopback') {
      await this.connectLoopback();
      return;
    }
    if (this.target() === 'editor') {
      await this.connectEditor();
      return;
    }
    await this.connectChrome();
  }

  private async enrollDevice(
    source: string,
    label: string,
    extra?: { clientApp?: string; clientVersion?: string },
  ): Promise<{
    token: string;
    deviceId?: string;
    teamId?: string;
    ownerUserId?: string;
    projects: { id: string; name: string }[];
  } | null> {
    const client = this.auth.getClient();
    const session = this.auth.session();
    if (!client || !session?.access_token) {
      this.status.set('error');
      this.message.set('Sign in required.');
      return null;
    }

    if (!this.auth.membership()) {
      await this.auth.refreshMembership();
    }
    if (!this.auth.membership()) {
      this.status.set('error');
      this.message.set('Your account is not on a team yet, so the extension cannot connect.');
      return null;
    }

    const res = await fetch(`${this.auth.functionsBaseUrl()}/enroll-device`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        apikey: readAppConfig().supabasePublishableKey,
        Authorization: `Bearer ${session.access_token}`,
      },
      body: JSON.stringify({ source, label, ...extra }),
    });
    const body = (await res.json().catch(() => ({}))) as {
      error?: string;
      token?: string;
      deviceId?: string;
      teamId?: string;
      ownerUserId?: string;
      projects?: { id: string; name: string }[];
    };
    if (!res.ok || !body.token) {
      this.status.set('error');
      this.message.set(body.error ?? 'Could not create a device session.');
      return null;
    }
    return {
      token: body.token,
      deviceId: body.deviceId,
      teamId: body.teamId,
      ownerUserId: body.ownerUserId,
      projects: body.projects ?? [],
    };
  }

  private async connectChrome(): Promise<void> {
    const extensionId = this.route.snapshot.queryParamMap.get('ext')?.trim() ?? '';
    const source = this.route.snapshot.queryParamMap.get('source')?.trim() || 'meet';
    const label =
      this.route.snapshot.queryParamMap.get('label')?.trim() ||
      (source === 'meet' ? 'Chrome Meet' : 'Editor');
    // Echoed back so the extension accepts only the sign-in it started (single-use).
    const enrollState = this.route.snapshot.queryParamMap.get('state')?.trim() ?? '';

    if (!extensionId || !isChromeExtensionId(extensionId)) {
      this.status.set('error');
      this.message.set('Open this page from the Runtime Chrome extension Sign in button.');
      return;
    }

    try {
      const enrolled = await this.enrollDevice(source, label);
      if (!enrolled) {
        return;
      }

      const runtime = chromeRuntime();
      if (!runtime?.sendMessage) {
        this.status.set('error');
        this.message.set(
          'Chrome extension bridge not available. Confirm the unpacked Runtime Meet extension is installed, then try again.',
        );
        return;
      }

      const config = readAppConfig();
      const response = await new Promise<{ ok?: boolean; error?: string }>((resolve) => {
        runtime.sendMessage(
          extensionId,
          {
            type: 'RUNTIME_ENROLL',
            state: enrollState,
            supabaseUrl: config.supabaseUrl,
            deviceToken: enrolled.token,
            projects: enrolled.projects,
          },
          (raw) => {
            if (runtime.lastError) {
              resolve({ ok: false, error: runtime.lastError.message });
              return;
            }
            resolve((raw as { ok?: boolean; error?: string }) ?? { ok: true });
          },
        );
      });

      if (!response.ok) {
        this.status.set('error');
        this.message.set(
          response.error ??
            'Extension did not accept the session. Reload the extension and try Sign in again.',
        );
        return;
      }

      this.status.set('connected');
      this.message.set(
        'Chrome extension connected. You can return to your meeting, continue browsing, or open your dashboard.',
      );
    } catch {
      this.status.set('error');
      this.message.set('Connection failed. Check your network and try again.');
    }
  }

  private async connectLoopback(): Promise<void> {
    const callback = this.loopbackCallback;
    const clientApp = this.loopbackApp;
    const ideName = displayNameForClientApp(clientApp);
    const clientVersion = parseSafeClientVersion(this.route.snapshot.queryParamMap.get('clientVersion'));
    const state = this.route.snapshot.queryParamMap.get('state')?.trim() ?? '';
    const label =
      this.route.snapshot.queryParamMap.get('label')?.trim() || `${ideName} @ Runtime`;

    if (!callback || !state) {
      this.status.set('error');
      this.message.set(`Open this page from RunTime: Sign In in ${ideName} so the sign-in is included.`);
      return;
    }

    try {
      // Omit clientVersion when the IDE did not send one, so the device stays "version unknown".
      const enrolled = await this.enrollDevice('editor', label, {
        clientApp,
        ...(clientVersion ? { clientVersion } : {}),
      });
      if (!enrolled) {
        return;
      }

      const config = readAppConfig();
      const params = new URLSearchParams({
        token: enrolled.token,
        supabaseUrl: config.supabaseUrl,
        state,
      });
      if (enrolled.deviceId) params.set('deviceId', enrolled.deviceId);
      if (enrolled.teamId) params.set('teamId', enrolled.teamId);
      if (enrolled.ownerUserId) params.set('ownerUserId', enrolled.ownerUserId);

      this.status.set('connected');
      this.message.set(
        `${ideName} is finishing sign-in. You can close this tab once ${ideName} shows it is connected.`,
      );
      // Top-level navigation to the local listener that the IDE started for this sign-in.
      window.location.href = `${callback}?${params.toString()}`;
    } catch {
      this.status.set('error');
      this.message.set('Connection failed. Check your network and try again.');
    }
  }

  private async connectEditor(): Promise<void> {
    const uriScheme = this.route.snapshot.queryParamMap.get('uriScheme')?.trim() ?? '';
    const extensionId = this.route.snapshot.queryParamMap.get('extensionId')?.trim() ?? '';
    const state = this.route.snapshot.queryParamMap.get('state')?.trim() ?? '';
    const clientApp = parseLoopbackClientApp(this.route.snapshot.queryParamMap.get('clientApp'));
    const clientVersion = parseSafeClientVersion(this.route.snapshot.queryParamMap.get('clientVersion'));
    const label =
      this.route.snapshot.queryParamMap.get('label')?.trim() ||
      `${uriScheme || 'Editor'} @ Runtime`;

    if (!isSafeUriScheme(uriScheme) || !isSafeExtensionId(extensionId)) {
      this.status.set('error');
      this.message.set(
        'Open this page from Runtime: Sign In in Cursor or VS Code so the editor callback is included.',
      );
      return;
    }

    try {
      const enrolled = await this.enrollDevice('editor', label, {
        clientApp: isIdeLoopbackApp(clientApp) ? undefined : clientApp,
        ...(clientVersion ? { clientVersion } : {}),
      });
      if (!enrolled) {
        return;
      }

      const config = readAppConfig();
      const params = new URLSearchParams({
        token: enrolled.token,
        supabaseUrl: config.supabaseUrl,
      });
      if (state) {
        params.set('state', state);
      }

      const callback = `${uriScheme}://${extensionId}/enroll?${params.toString()}`;
      this.lastEditorCallback = callback;
      this.status.set('connected');
      this.message.set(
        'Editor connected. If your editor did not open automatically, use Open editor below.',
      );

      // Prefer navigation so the OS hands the URI to the installed editor.
      window.location.href = callback;
    } catch {
      this.status.set('error');
      this.message.set('Connection failed. Check your network and try again.');
    }
  }

  protected openEditorFallback(): void {
    if (!this.lastEditorCallback) {
      void this.retry();
      return;
    }
    window.location.href = this.lastEditorCallback;
  }
}
