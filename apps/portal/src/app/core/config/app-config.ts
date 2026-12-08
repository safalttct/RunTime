import { environment } from '../../../environments/environment.generated';

export interface AppConfig {
  version: string;
  supabaseUrl: string;
  supabasePublishableKey: string;
  /** Build-time overrides; runtime also probes /auth/v1/settings. */
  oauthGoogle: boolean;
  oauthGithub: boolean;
}

export function readAppConfig(): AppConfig {
  return {
    version: typeof environment.version === 'string' ? environment.version : '0.0.0',
    supabaseUrl: environment.supabaseUrl.trim(),
    supabasePublishableKey: environment.supabasePublishableKey.trim(),
    oauthGoogle: Boolean(environment.oauthGoogle),
    oauthGithub: Boolean(environment.oauthGithub),
  };
}

export function isAppConfigured(config: AppConfig = readAppConfig()): boolean {
  return Boolean(config.supabaseUrl && config.supabasePublishableKey);
}
