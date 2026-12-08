import { Injectable, signal } from '@angular/core';
import {
  AuthError,
  Session,
  SupabaseClient,
  User,
  createClient,
} from '@supabase/supabase-js';
import { isAppConfigured, readAppConfig } from '../config/app-config';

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

/** Portal idle timeout — sign out after this much inactivity. */
const IDLE_TIMEOUT_MS = 30 * 60 * 1000;
const IDLE_CHECK_MS = 60_000;
const LAST_ACTIVITY_KEY = 'runtime.portal.lastActivityAt';

@Injectable({ providedIn: 'root' })
export class AuthService {
  private readonly client: SupabaseClient | null;
  private readonly readyPromise: Promise<void>;
  private oauthProbe: Promise<OAuthAvailability> | null = null;
  private idleTimer: ReturnType<typeof setInterval> | null = null;
  private readonly onUserActivity = (): void => {
    this.touchActivity();
  };

  readonly status = signal<AuthStatus>('loading');
  readonly user = signal<User | null>(null);
  readonly session = signal<Session | null>(null);
  readonly membership = signal<Membership | null>(null);
  readonly oauth = signal<OAuthAvailability>({ google: false, github: false });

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

  async refreshMembership(): Promise<Membership | null> {
    if (!this.client || !this.user()) {
      this.membership.set(null);
      return null;
    }

    const { data, error } = await this.client
      .from('team_memberships')
      .select('team_id, role, teams(name, slug)')
      .eq('user_id', this.user()!.id)
      .maybeSingle();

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
    if (session) {
      await this.refreshMembership();
      this.startIdleWatch();
    } else {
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

  private async checkIdleTimeout(): Promise<void> {
    if (!this.session()) {
      this.stopIdleWatch();
      return;
    }
    if (Date.now() - this.lastActivityAt() < IDLE_TIMEOUT_MS) {
      return;
    }
    await this.signOut();
  }
}
