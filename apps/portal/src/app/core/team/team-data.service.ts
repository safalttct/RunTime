import { Injectable, inject } from '@angular/core';
import { AuthService } from '../auth/auth.service';

export interface TeamMemberRow {
  userId: string;
  role: 'admin' | 'member';
  displayName: string | null;
  email?: string | null;
}

export interface ProjectRow {
  id: string;
  name: string;
  archivedAt: string | null;
  aliases: string[];
}

export interface DeviceRow {
  id: string;
  source: 'editor' | 'meet';
  label: string | null;
  createdAt: string;
  revokedAt: string | null;
}

@Injectable({ providedIn: 'root' })
export class TeamDataService {
  private readonly auth = inject(AuthService);

  async listMembers(): Promise<TeamMemberRow[]> {
    const client = this.auth.getClient();
    const membership = this.auth.membership();
    if (!client || !membership) {
      return [];
    }

    const { data, error } = await client
      .from('team_memberships')
      .select('user_id, role, profiles(display_name)')
      .eq('team_id', membership.teamId)
      .order('created_at', { ascending: true });

    if (error || !data) {
      return [];
    }

    return data.map((row) => {
      const profile = row.profiles as unknown as { display_name: string | null } | null;
      return {
        userId: row.user_id as string,
        role: row.role as 'admin' | 'member',
        displayName: profile?.display_name ?? null,
      };
    });
  }

  async listProjects(): Promise<ProjectRow[]> {
    const client = this.auth.getClient();
    const membership = this.auth.membership();
    if (!client || !membership) {
      return [];
    }

    const { data, error } = await client
      .from('projects')
      .select('id, name, archived_at, project_aliases(alias)')
      .eq('team_id', membership.teamId)
      .order('name');

    if (error || !data) {
      return [];
    }

    return data.map((row) => {
      const aliases = (row.project_aliases as unknown as { alias: string }[] | null) ?? [];
      return {
        id: row.id as string,
        name: row.name as string,
        archivedAt: (row.archived_at as string | null) ?? null,
        aliases: aliases.map((a) => a.alias),
      };
    });
  }

  async createProject(name: string): Promise<{ error: string | null; id?: string }> {
    const client = this.auth.getClient();
    const membership = this.auth.membership();
    if (!client || !membership) {
      return { error: 'Not signed in.' };
    }

    const { data, error } = await client
      .from('projects')
      .insert({ team_id: membership.teamId, name: name.trim() })
      .select('id')
      .single();

    if (error) {
      return { error: error.message };
    }
    return { error: null, id: data.id as string };
  }

  async addAlias(projectId: string, alias: string): Promise<{ error: string | null }> {
    const client = this.auth.getClient();
    if (!client) {
      return { error: 'Not signed in.' };
    }
    const { error } = await client
      .from('project_aliases')
      .insert({ project_id: projectId, alias: alias.trim() });
    return { error: error?.message ?? null };
  }

  async archiveProject(projectId: string): Promise<{ error: string | null }> {
    const client = this.auth.getClient();
    if (!client) {
      return { error: 'Not signed in.' };
    }
    const { error } = await client
      .from('projects')
      .update({ archived_at: new Date().toISOString() })
      .eq('id', projectId);
    return { error: error?.message ?? null };
  }

  async listDevices(): Promise<DeviceRow[]> {
    const client = this.auth.getClient();
    if (!client || !this.auth.user()) {
      return [];
    }

    const { data, error } = await client
      .from('devices')
      .select('id, source, label, created_at, revoked_at')
      .eq('owner_user_id', this.auth.user()!.id)
      .order('created_at', { ascending: false });

    if (error || !data) {
      return [];
    }

    return data.map((row) => ({
      id: row.id as string,
      source: row.source as 'editor' | 'meet',
      label: (row.label as string | null) ?? null,
      createdAt: row.created_at as string,
      revokedAt: (row.revoked_at as string | null) ?? null,
    }));
  }

  async startPairing(): Promise<{ code?: string; expiresAt?: string; error?: string }> {
    const session = this.auth.session();
    if (!session) {
      return { error: 'Not signed in.' };
    }

    try {
      const res = await fetch(`${this.auth.functionsBaseUrl()}/pair-start`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${session.access_token}`,
          'Content-Type': 'application/json',
        },
        body: '{}',
      });
      const body = await res.json();
      if (!res.ok) {
        return { error: body.error ?? 'Could not create pairing code.' };
      }
      return { code: body.code, expiresAt: body.expiresAt };
    } catch {
      return { error: 'Could not reach pairing service.' };
    }
  }

  async revokeDevice(deviceId: string): Promise<{ error: string | null }> {
    const client = this.auth.getClient();
    if (!client) {
      return { error: 'Not signed in.' };
    }
    const { error } = await client
      .from('devices')
      .update({ revoked_at: new Date().toISOString() })
      .eq('id', deviceId)
      .eq('owner_user_id', this.auth.user()!.id);
    return { error: error?.message ?? null };
  }
}
