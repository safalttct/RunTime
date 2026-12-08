import { Injectable, inject } from '@angular/core';
import { AuthService } from '../auth/auth.service';
import { ProjectRow, TeamDataService } from '../team/team-data.service';

export interface GithubRepo {
  id: number;
  name: string;
  fullName: string;
  private: boolean;
  htmlUrl: string;
  description: string | null;
  updatedAt: string;
}

export interface GithubImportResult {
  imported: string[];
  skipped: string[];
  errors: string[];
}

@Injectable({ providedIn: 'root' })
export class GithubReposService {
  private readonly auth = inject(AuthService);
  private readonly team = inject(TeamDataService);

  hasGithubToken(): boolean {
    return Boolean(this.auth.providerToken());
  }

  async listRepos(): Promise<{ repos: GithubRepo[]; error: string | null; needsReconnect: boolean }> {
    const token = this.auth.providerToken();
    if (!token) {
      return {
        repos: [],
        error: 'Connect GitHub with repository access to import projects.',
        needsReconnect: true,
      };
    }

    const repos: GithubRepo[] = [];
    let page = 1;
    const perPage = 100;

    try {
      while (page <= 5) {
        const res = await fetch(
          `https://api.github.com/user/repos?per_page=${perPage}&page=${page}&sort=updated&affiliation=owner,collaborator,organization_member`,
          {
            headers: {
              Accept: 'application/vnd.github+json',
              Authorization: `Bearer ${token}`,
              'X-GitHub-Api-Version': '2022-11-28',
            },
          },
        );

        if (res.status === 401 || res.status === 403) {
          return {
            repos: [],
            error: 'GitHub access expired or is missing the repo scope. Reconnect GitHub to continue.',
            needsReconnect: true,
          };
        }

        if (!res.ok) {
          const body = (await res.json().catch(() => null)) as { message?: string } | null;
          return {
            repos: [],
            error: body?.message ?? `GitHub API error (${res.status}).`,
            needsReconnect: false,
          };
        }

        const batch = (await res.json()) as Array<{
          id: number;
          name: string;
          full_name: string;
          private: boolean;
          html_url: string;
          description: string | null;
          updated_at: string;
        }>;

        for (const row of batch) {
          repos.push({
            id: row.id,
            name: row.name,
            fullName: row.full_name,
            private: row.private,
            htmlUrl: row.html_url,
            description: row.description,
            updatedAt: row.updated_at,
          });
        }

        if (batch.length < perPage) {
          break;
        }
        page += 1;
      }

      return { repos, error: null, needsReconnect: false };
    } catch {
      return {
        repos: [],
        error: 'Could not reach GitHub. Check your network and try again.',
        needsReconnect: false,
      };
    }
  }

  async importRepos(
    selected: readonly GithubRepo[],
    existing: readonly ProjectRow[],
  ): Promise<GithubImportResult> {
    const imported: string[] = [];
    const skipped: string[] = [];
    const errors: string[] = [];

    const known = new Set<string>();
    for (const project of existing) {
      known.add(normalizeKey(project.name));
      for (const alias of project.aliases) {
        known.add(normalizeKey(alias));
      }
    }

    for (const repo of selected) {
      const keys = [normalizeKey(repo.name), normalizeKey(repo.fullName)];
      if (keys.some((key) => known.has(key))) {
        skipped.push(repo.fullName);
        continue;
      }

      const created = await this.team.createProject(repo.name);
      if (created.error || !created.id) {
        // Name collision — try full_name as project title once.
        if (created.error?.toLowerCase().includes('duplicate') || created.error?.toLowerCase().includes('unique')) {
          const retry = await this.team.createProject(repo.fullName);
          if (retry.error || !retry.id) {
            errors.push(`${repo.fullName}: ${retry.error ?? created.error ?? 'Could not create project.'}`);
            continue;
          }
          await this.ensureAliases(retry.id, [repo.name, repo.fullName]);
          known.add(normalizeKey(repo.fullName));
          known.add(normalizeKey(repo.name));
          imported.push(repo.fullName);
          continue;
        }
        errors.push(`${repo.fullName}: ${created.error ?? 'Could not create project.'}`);
        continue;
      }

      await this.ensureAliases(created.id, [repo.name, repo.fullName]);
      known.add(normalizeKey(repo.name));
      known.add(normalizeKey(repo.fullName));
      imported.push(repo.fullName);
    }

    return { imported, skipped, errors };
  }

  private async ensureAliases(projectId: string, aliases: string[]): Promise<void> {
    const unique = [...new Set(aliases.map((a) => a.trim()).filter(Boolean))];
    for (const alias of unique) {
      await this.team.addAlias(projectId, alias);
    }
  }
}

function normalizeKey(value: string): string {
  return value.trim().toLowerCase();
}
