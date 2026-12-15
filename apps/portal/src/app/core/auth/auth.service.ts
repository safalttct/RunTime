import { Injectable, Injector, inject, signal } from '@angular/core';
import { Router } from '@angular/router';
import {
  AuthError,
  Session,
  SupabaseClient,
  User,
  createClient,
} from '@supabase/supabase-js';
import { isAppConfigured, readAppConfig } from '../config/app-config';
import { TeamSettingsService } from '../settings/team-settings.service';
import {
  DEFAULT_PORTAL_IDLE_TIMEOUT_MINUTES,
  isPortalIdleExpired,
  portalIdleTimeoutMs,
} from './portal-idle';

export type AuthStatus = 'loading' | 'authenticated' | 'unauthenticated' | 'misconfigured';
export type TeamRole = 'admin' | 'member';

export interface Membership {
  teamId: string;
  role: TeamRole;
  teamName: string;
  teamSlug: string;
}

export interface OAuthAvailability {
  google: boolean;
  github: boolean;
}

/** Default portal idle timeout — overridden by team_settings when loaded. */
const DEFAULT_IDLE_TIMEOUT_MS = portalIdleTimeoutMs(DEFAULT_PORTAL_IDLE_TIMEOUT_MINUTES);
const IDLE_CHECK_MS = 60_000;
const LAST_ACTIVITY_KEY = 'runtime.portal.lastActivityAt';

/** Identity + email + repository list for GitHub import. */
const GITHUB_OAUTH_SCOPES = 'read:user user:email repo';

@Injectable({ providedIn: 'root' })
export class AuthService {
  private readonly injector = inject(Injector);
  private readonly router = inject(Router);
  private readonly client: SupabaseClient | null;
  private readonly readyPromise: Promise<void>;
  private oauthProbe: Promise<OAuthAvailability> | null = null;
  private membershipLoad: { userId: string; promise: Promise<Membership | null> } | null = null;
  private membershipLoadedFor: string | null = null;
  private unauthorizedPromise: Promise<void> | null = null;
  private idleTimer: ReturnType<typeof setInterval> | null = null;
  private idleTimeoutMs = DEFAULT_IDLE_TIMEOUT_MS;
  private readonly onUserActivity = (): void => {
    this.touchActivity();
  };

  readonly status = signal<AuthStatus>('loading');
  readonly user = signal<User | null>(null);
  readonly session = signal<Session | null>(null);
  readonly membership = signal<Membership | null>(null);
  readonly oauth = signal<OAuthAvailability>({ google: false, github: false });
  /** GitHub (or other) OAuth access token from the current session — used for repo import. */
  readonly providerToken = signal<string | null>(null);
  readonly provider = signal<string | null>(null);

  constructor() {
    if (!isAppConfigured()) {
      this.client = null;
      this.status.set('misconfigured');
      this.readyPromise = Promise.resolve();
      return;
    }

    const config = readAppConfig();
    this.client = createClient(config.supabaseUrl, config.supabasePublishableKey, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true,
      },
    });

    this.oauth.set({
      google: config.oauthGoogle,
      github: config.oauthGithub,
    });

    this.readyPromise = this.restoreSession().then(async () => {
      await this.refreshOAuthAvailability();
    });
    this.client.auth.onAuthStateChange((_event, session) => {
      void this.applySession(session);
    });
  }

  whenReady(): Promise<void> {
    return this.readyPromise;
  }

  isConfigured(): boolean {
    return this.client !== null;
  }

  getClient(): SupabaseClient | null {
    return this.client;
  }

  functionsBaseUrl(): string {
    return `${readAppConfig().supabaseUrl.replace(/\/$/, '')}/functions/v1`;
  }

  async refreshOAuthAvailability(): Promise<OAuthAvailability> {
    if (!this.oauthProbe) {
      this.oauthProbe = this.probeOAuth();
    }
    const availability = await this.oauthProbe;
    this.oauth.set(availability);
    return availability;
  }

  async signIn(email: string, password: string): Promise<{ error: AuthError | null }> {
    if (!this.client) {
      return {
        error: {
          name: 'AuthError',
          message: 'Supabase is not configured.',
        } as AuthError,
      };
    }

    const { data, error } = await this.client.auth.signInWithPassword({ email, password });
    if (!error) {
      await this.applySession(data.session);
    }
    return { error };
  }

  /**
   * Email signup must go through the signup Edge Function (CAPTCHA + admin createUser).
   * Direct Auth /signup is disabled for email so captcha cannot be bypassed.
   */
  async signUpWithCaptcha(input: {
    email: string;
    password: string;
    displayName?: string;
    captchaToken: string;
    captchaAnswer: string;
  }): Promise<{ error: string | null }> {
    if (!this.client) {
      return { error: 'Supabase is not configured.' };
    }

    try {
      const res = await fetch(`${this.functionsBaseUrl()}/signup`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          apikey: readAppConfig().supabasePublishableKey,
        },
        body: JSON.stringify({
          email: input.email,
          password: input.password,
          displayName: input.displayName,
          captchaToken: input.captchaToken,
          captchaAnswer: input.captchaAnswer,
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        return { error: body.error ?? 'Sign-up failed.' };
      }

      const { error } = await this.signIn(input.email, input.password);
      if (error) {
        return {
          error:
            error.message ||
            'Account created but sign-in failed. Try signing in with your new password.',
        };
      }
      return { error: null };
    } catch {
      return { error: 'Could not reach signup service.' };
    }
  }

  async signInWithOAuth(provider: 'google' | 'github'): Promise<{ error: AuthError | null }> {
    if (!this.client) {
      return {
        error: {
          name: 'AuthError',
          message: 'Supabase is not configured.',
        } as AuthError,
      };
    }

    const available = this.oauth();
    if ((provider === 'google' && !available.google) || (provider === 'github' && !available.github)) {
      return {
        error: {
          name: 'AuthError',
          message: 'This sign-in provider is not enabled.',
        } as AuthError,
      };
    }

    const { error } = await this.client.auth.signInWithOAuth({
      provider,
      options: {
        redirectTo: `${window.location.origin}/`,
        // GitHub: identity + email + repo list for "Import from GitHub".
        scopes: provider === 'github' ? GITHUB_OAUTH_SCOPES : undefined,
      },
    });
    return { error };
  }

  /**
   * Re-authorize GitHub with repo scopes (needed after scope upgrades, or for
   * email/password users who want to import repositories).
   */
  /** Name stored on the profile row, then auth metadata, then the GitHub account name. */
  profileDisplayName(): string {
    const metadata = this.user()?.user_metadata as Record<string, unknown> | undefined;
    const fromMeta = [metadata?.['display_name'], metadata?.['full_name'], metadata?.['name']].find(
      (value) => typeof value === 'string' && value.trim(),
    );
    if (typeof fromMeta === 'string') {
      return fromMeta.trim();
    }
    const email = this.user()?.email ?? '';
    return email.split('@')[0] || '';
  }

  githubAccount(): { username: string } | null {
    const identity = (this.user()?.identities ?? []).find((item) => item.provider === 'github');
    if (!identity) {
      return null;
    }
    const data = identity.identity_data ?? {};
    const username = [data['user_name'], data['preferred_username'], data['name']].find(
      (value) => typeof value === 'string' && value.trim(),
    );
    return { username: typeof username === 'string' ? username.trim() : 'GitHub account' };
  }

  /**
   * True when this person chose a password. A linked GitHub account has no password
   * until one is saved on the profile page, even if Supabase also stored an email identity.
   */
  needsCurrentPassword(): boolean {
    const user = this.user();
    if (!user) {
      return false;
    }
    const metadata = user.user_metadata as Record<string, unknown> | undefined;
    if (metadata?.['password_set'] === true) {
      return true;
    }
    if (this.githubAccount()) {
      return false;
    }
    return user.app_metadata?.['provider'] === 'email';
  }

  async updateDisplayName(displayName: string): Promise<{ error: string | null }> {
    const name = displayName.trim();
    if (!name || name.length > 80) {
      return { error: 'Enter a name up to 80 characters.' };
    }
    const client = this.client;
    const user = this.user();
    if (!client || !user) {
      return { error: 'Not signed in.' };
    }

    const { error: profileError } = await client.from('profiles').update({ display_name: name }).eq('user_id', user.id);
    if (profileError) {
      return { error: profileError.message };
    }

    const { data, error } = await client.auth.updateUser({ data: { display_name: name } });
    if (error) {
      return { error: error.message };
    }
    if (data.user) {
      this.user.set(data.user);
    }
    return { error: null };
  }

  async updatePassword(nextPassword: string, currentPassword: string | null): Promise<{ error: string | null }> {
    if (nextPassword.length < 6) {
      return { error: 'Password must be at least 6 characters.' };
    }
    const client = this.client;
    const user = this.user();
    if (!client || !user?.email) {
      return { error: 'Not signed in.' };
    }

    if (this.needsCurrentPassword()) {
      if (!currentPassword) {
        return { error: 'Enter your current password.' };
      }
      const { error: checkError } = await client.auth.signInWithPassword({
        email: user.email,
        password: currentPassword,
      });
      if (checkError) {
        return { error: 'Current password is incorrect.' };
      }
    }

    const { data, error } = await client.auth.updateUser({
      password: nextPassword,
      data: { password_set: true },
    });
    if (error) {
      return { error: error.message };
    }
    if (data.user) {
      this.user.set(data.user);
    }
    return { error: null };
  }

  /** Links GitHub to the current account. Email sign-in stays in place. */
  async linkGitHub(redirectPath: string): Promise<{ error: AuthError | null }> {
    if (!this.client) {
      return { error: { name: 'AuthError', message: 'Supabase is not configured.' } as AuthError };
    }
    if (!this.oauth().github) {
      return { error: { name: 'AuthError', message: 'GitHub sign-in is not enabled.' } as AuthError };
    }
    const redirectTo = `${window.location.origin}${redirectPath.startsWith('/') ? redirectPath : `/${redirectPath}`}`;
    const { error } = await this.client.auth.linkIdentity({
      provider: 'github',
      options: {
        redirectTo,
        scopes: GITHUB_OAUTH_SCOPES,
      },
    });
    return { error };
  }

  async connectGitHubRepos(redirectPath = '/'): Promise<{ error: AuthError | null }> {
    if (!this.client) {
      return {
        error: {
          name: 'AuthError',
          message: 'Supabase is not configured.',
        } as AuthError,
      };
    }

    const available = this.oauth();
    if (!available.github) {
      return {
        error: {
          name: 'AuthError',
          message: 'GitHub sign-in is not enabled.',
        } as AuthError,
      };
    }

    const redirectTo = `${window.location.origin}${redirectPath.startsWith('/') ? redirectPath : `/${redirectPath}`}`;
    const { error } = await this.client.auth.signInWithOAuth({
      provider: 'github',
      options: {
        redirectTo,
        scopes: GITHUB_OAUTH_SCOPES,
        queryParams: { prompt: 'consent' },
      },
    });
    return { error };
  }

  async fetchCaptchaChallenge(): Promise<{ token: string; prompt: string } | { error: string }> {
    try {
      const res = await fetch(`${this.functionsBaseUrl()}/captcha`, {
        method: 'GET',
        headers: { apikey: readAppConfig().supabasePublishableKey },
      });
      const body = await res.json();
      if (!res.ok) {
        return { error: body.error ?? 'Could not load captcha.' };
      }
      return { token: body.token, prompt: body.prompt };
    } catch {
      return { error: 'Could not reach captcha service.' };
    }
  }

  async signOut(): Promise<void> {
    if (!this.client) {
      return;
    }
    this.stopIdleWatch();
    await this.client.auth.signOut();
    await this.applySession(null);
  }

  /**
   * Signs the user out and redirects to /login when an API call returns 401 Unauthorized.
   * Coalesced so multiple concurrent 401s only trigger one logout + navigation.
   */
  handleUnauthorized(): Promise<void> {
    if (this.unauthorizedPromise) {
      return this.unauthorizedPromise;
    }
    this.unauthorizedPromise = (async () => {
      try {
        await this.signOut();
      } finally {
        this.unauthorizedPromise = null;
        void this.router.navigateByUrl('/login');
      }
    })();
    return this.unauthorizedPromise;
  }

  /**
   * Loads the signed-in user's team membership.
   *
   * - Concurrent calls for the same user share one request.
   * - `reuse: true` returns the membership already loaded for this user. Session restore uses it,
   *   because restore and the INITIAL_SESSION auth event both ask for membership on boot.
   * - Without `reuse` it always reads again, so sign-up and pairing see new memberships.
   */
  async refreshMembership(options: { reuse?: boolean } = {}): Promise<Membership | null> {
    const userId = this.user()?.id;
    if (!this.client || !userId) {
      this.membership.set(null);
      return null;
    }

    if (options.reuse && this.membershipLoadedFor === userId) {
      return this.membership();
    }
    if (this.membershipLoad?.userId === userId) {
      return this.membershipLoad.promise;
    }

    const load = { userId, promise: this.loadMembership(userId) };
    this.membershipLoad = load;
    try {
      return await load.promise;
    } finally {
      if (this.membershipLoad === load) {
        this.membershipLoad = null;
      }
    }
  }

  private async loadMembership(userId: string): Promise<Membership | null> {
    if (!this.client) {
      return null;
    }

    const { data, error } = await this.client
      .from('team_memberships')
      .select('team_id, role, teams(name, slug)')
      .eq('user_id', userId)
      .maybeSingle();

    this.membershipLoadedFor = userId;
    if (error || !data) {
      this.membership.set(null);
      return null;
    }

    const team = data.teams as unknown as { name: string; slug: string } | null;
    const membership: Membership = {
      teamId: data.team_id as string,
      role: data.role as TeamRole,
      teamName: team?.name ?? 'Team',
      teamSlug: team?.slug ?? 'default',
    };
    this.membership.set(membership);
    return membership;
  }

  homePathForRole(role: TeamRole | null | undefined): string {
    return role === 'admin' ? '/admin' : '/app';
  }

  private async probeOAuth(): Promise<OAuthAvailability> {
    const config = readAppConfig();
    const fallback = { google: config.oauthGoogle, github: config.oauthGithub };
    try {
      const res = await fetch(`${config.supabaseUrl.replace(/\/$/, '')}/auth/v1/settings`, {
        headers: {
          apikey: config.supabasePublishableKey,
          Authorization: `Bearer ${config.supabasePublishableKey}`,
        },
      });
      if (!res.ok) {
        return fallback;
      }
      const body = await res.json();
      const external = body.external ?? {};
      return {
        google: Boolean(external.google) || fallback.google,
        github: Boolean(external.github) || fallback.github,
      };
    } catch {
      return fallback;
    }
  }

  private async restoreSession(): Promise<void> {
    if (!this.client) {
      return;
    }

    const { data } = await this.client.auth.getSession();
    await this.applySession(data.session);
  }

  private async applySession(session: Session | null): Promise<void> {
    this.session.set(session);
    this.user.set(session?.user ?? null);
    this.status.set(session ? 'authenticated' : 'unauthenticated');
    this.providerToken.set(session?.provider_token ?? null);
    const identities = session?.user?.identities ?? [];
    const githubIdentity = identities.find((identity) => identity.provider === 'github');
    this.provider.set(
      githubIdentity?.provider ??
        (typeof session?.user?.app_metadata?.['provider'] === 'string'
          ? (session.user.app_metadata['provider'] as string)
          : null),
    );
    if (session) {
      await this.refreshMembership({ reuse: true });
      this.startIdleWatch();
      // Lazy resolve avoids circular DI with TeamSettingsService → AuthService.
      void this.injector.get(TeamSettingsService).ensureLoaded();
    } else {
      this.membershipLoadedFor = null;
      this.membership.set(null);
      this.stopIdleWatch();
    }
  }

  private touchActivity(): void {
    try {
      localStorage.setItem(LAST_ACTIVITY_KEY, String(Date.now()));
    } catch {
      // private mode / blocked storage — idle still checked against in-memory timer start
    }
  }

  private lastActivityAt(): number {
    try {
      const raw = localStorage.getItem(LAST_ACTIVITY_KEY);
      const parsed = raw ? Number(raw) : NaN;
      if (Number.isFinite(parsed)) {
        return parsed;
      }
    } catch {
      // ignore
    }
    return Date.now();
  }

  private startIdleWatch(): void {
    if (typeof window === 'undefined' || this.idleTimer) {
      return;
    }
    this.touchActivity();
    window.addEventListener('pointerdown', this.onUserActivity, { passive: true });
    window.addEventListener('keydown', this.onUserActivity, { passive: true });
    window.addEventListener('visibilitychange', this.onUserActivity);
    this.idleTimer = setInterval(() => {
      void this.checkIdleTimeout();
    }, IDLE_CHECK_MS);
  }

  private stopIdleWatch(): void {
    if (typeof window !== 'undefined') {
      window.removeEventListener('pointerdown', this.onUserActivity);
      window.removeEventListener('keydown', this.onUserActivity);
      window.removeEventListener('visibilitychange', this.onUserActivity);
    }
    if (this.idleTimer) {
      clearInterval(this.idleTimer);
      this.idleTimer = null;
    }
    try {
      localStorage.removeItem(LAST_ACTIVITY_KEY);
    } catch {
      // ignore
    }
  }

  /** Applies admin team setting for portal idle sign-out (minutes, clamped 5–480). */
  setPortalIdleTimeoutMinutes(minutes: number): void {
    this.idleTimeoutMs = portalIdleTimeoutMs(minutes);
  }

  private async checkIdleTimeout(): Promise<void> {
    if (!this.session()) {
      this.stopIdleWatch();
      return;
    }
    if (!isPortalIdleExpired(this.lastActivityAt(), Date.now(), this.idleTimeoutMs)) {
      return;
    }
    await this.signOut();
    void this.router.navigateByUrl('/login');
  }
}
