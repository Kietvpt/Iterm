import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type {
  AuthMethod,
  CreateServerInput,
  ServerEnvironment,
  ServerProfile,
  ServerSecurityMode,
} from '../shared/types.js';
import type { SecretVault } from '../security_gate/vault.js';

interface ServerRow {
  id: string;
  name: string;
  folder?: string;
  host: string;
  port: number;
  username: string;
  auth_method: AuthMethod;
  encrypted_secret: string | null;
  encrypted_passphrase: string | null;
  key_file_path: string | null;
  environment: ServerEnvironment;
  security_mode: ServerSecurityMode;
  tags_json: string;
  trusted_host_fingerprint: string | null;
  command_timeout_ms: number;
  created_at: string;
  updated_at: string;
}

export interface DecryptedServerCredentials {
  profile: ServerProfile;
  secret?: string;
  passphrase?: string;
}

/**
 * Manages Linux server profiles in local SQLite.
 * Public methods NEVER return decrypted secrets; only internal SSH connection setup
 * calls `getDecryptedCredentials` transiently in memory.
 */
export class ServerInventoryService {
  constructor(
    private readonly db: DatabaseSync,
    private readonly vault: SecretVault,
  ) {}

  private mapRow(row: ServerRow): ServerProfile {
    let tags: string[] = [];
    try {
      tags = JSON.parse(row.tags_json) as string[];
    } catch {
      tags = [];
    }
    return {
      id: row.id,
      name: row.name,
      folder: row.folder ?? '',
      host: row.host,
      port: row.port,
      username: row.username,
      authMethod: row.auth_method,
      keyFilePath: row.key_file_path ?? undefined,
      hasStoredSecret: Boolean(row.encrypted_secret),
      environment: row.environment,
      securityMode: row.security_mode,
      tags,
      trustedHostFingerprint: row.trusted_host_fingerprint ?? undefined,
      commandTimeoutMs: row.command_timeout_ms,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  listServers(): ServerProfile[] {
    const stmt = this.db.prepare('SELECT * FROM servers ORDER BY created_at DESC');
    const rows = stmt.all() as unknown as ServerRow[];
    return rows.map((r) => this.mapRow(r));
  }

  getServer(id: string): ServerProfile | null {
    const stmt = this.db.prepare('SELECT * FROM servers WHERE id = ?');
    const row = stmt.get(id) as unknown as ServerRow | undefined;
    return row ? this.mapRow(row) : null;
  }

  createServer(input: CreateServerInput): ServerProfile {
    const id = `srv_${crypto.randomBytes(6).toString('hex')}`;
    const now = new Date().toISOString();
    const env: ServerEnvironment = input.environment ?? 'dev';
    // Secure by Default: production servers default to PARANOID (100% approval required)
    const defaultMode: ServerSecurityMode = env === 'prod' ? 'PARANOID' : 'STANDARD';
    const securityMode = input.securityMode ?? defaultMode;

    const encryptedSecret = input.secret ? this.vault.encrypt(input.secret) : null;
    const encryptedPassphrase = input.passphrase ? this.vault.encrypt(input.passphrase) : null;

    const stmt = this.db.prepare(`
      INSERT INTO servers (
        id, name, folder, host, port, username, auth_method,
        encrypted_secret, encrypted_passphrase, key_file_path,
        environment, security_mode, tags_json,
        trusted_host_fingerprint, command_timeout_ms, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    stmt.run(
      id,
      input.name.trim(),
      input.folder?.trim() ?? '',
      input.host.trim(),
      input.port ?? 22,
      input.username.trim(),
      input.authMethod,
      encryptedSecret,
      encryptedPassphrase,
      input.keyFilePath?.trim() ?? null,
      env,
      securityMode,
      JSON.stringify(input.tags ?? []),
      null,
      input.commandTimeoutMs ?? 30000,
      now,
      now,
    );

    return this.getServer(id)!;
  }

  updateServer(id: string, patch: Partial<CreateServerInput>): ServerProfile | null {
    const row = this.db.prepare('SELECT * FROM servers WHERE id = ?').get(id) as unknown as
      | ServerRow
      | undefined;
    if (!row) return null;

    const now = new Date().toISOString();
    const encryptedSecret =
      patch.secret !== undefined
        ? patch.secret
          ? this.vault.encrypt(patch.secret)
          : null
        : row.encrypted_secret;
    const encryptedPassphrase =
      patch.passphrase !== undefined
        ? patch.passphrase
          ? this.vault.encrypt(patch.passphrase)
          : null
        : row.encrypted_passphrase;

    this.db
      .prepare(`
        UPDATE servers SET
          name = ?, folder = ?, host = ?, port = ?, username = ?,
          auth_method = ?, encrypted_secret = ?, encrypted_passphrase = ?,
          key_file_path = ?, environment = ?, security_mode = ?,
          tags_json = ?, command_timeout_ms = ?, updated_at = ?
        WHERE id = ?
      `)
      .run(
        patch.name !== undefined ? patch.name.trim() : row.name,
        patch.folder !== undefined ? patch.folder.trim() : (row.folder ?? ''),
        patch.host !== undefined ? patch.host.trim() : row.host,
        patch.port ?? row.port,
        patch.username !== undefined ? patch.username.trim() : row.username,
        patch.authMethod ?? row.auth_method,
        encryptedSecret,
        encryptedPassphrase,
        patch.keyFilePath !== undefined ? (patch.keyFilePath?.trim() || null) : row.key_file_path,
        patch.environment ?? row.environment,
        patch.securityMode ?? row.security_mode,
        patch.tags !== undefined ? JSON.stringify(patch.tags) : row.tags_json,
        patch.commandTimeoutMs ?? row.command_timeout_ms,
        now,
        id,
      );

    return this.getServer(id);
  }

  duplicateServer(id: string): ServerProfile | null {
    const creds = this.getDecryptedCredentials(id);
    if (!creds) return null;
    const { profile, secret, passphrase } = creds;
    return this.createServer({
      name: `${profile.name} (Copy)`,
      folder: profile.folder,
      host: profile.host,
      port: profile.port,
      username: profile.username,
      authMethod: profile.authMethod,
      keyFilePath: profile.keyFilePath,
      secret,
      passphrase,
      environment: profile.environment,
      securityMode: profile.securityMode,
      tags: profile.tags,
      commandTimeoutMs: profile.commandTimeoutMs,
    });
  }

  renameFolder(oldName: string, newName: string): number {
    const now = new Date().toISOString();
    const info = this.db
      .prepare('UPDATE servers SET folder = ?, updated_at = ? WHERE folder = ?')
      .run(newName.trim(), now, oldName);
    return Number(info.changes);
  }

  updateSecurityMode(id: string, securityMode: ServerSecurityMode): ServerProfile | null {
    const now = new Date().toISOString();
    const stmt = this.db.prepare(
      'UPDATE servers SET security_mode = ?, updated_at = ? WHERE id = ?',
    );
    const info = stmt.run(securityMode, now, id);
    if (info.changes === 0) return null;
    return this.getServer(id);
  }

  setTrustedHostFingerprint(id: string, fingerprint: string): void {
    const now = new Date().toISOString();
    this.db
      .prepare('UPDATE servers SET trusted_host_fingerprint = ?, updated_at = ? WHERE id = ?')
      .run(fingerprint, now, id);
  }

  deleteServer(id: string): boolean {
    const info = this.db.prepare('DELETE FROM servers WHERE id = ?').run(id);
    return Number(info.changes) > 0;
  }

  /**
   * Internal-only method used transiently when establishing an SSH2 socket.
   */
  getDecryptedCredentials(id: string): DecryptedServerCredentials | null {
    const row = this.db.prepare('SELECT * FROM servers WHERE id = ?').get(id) as unknown as
      | ServerRow
      | undefined;
    if (!row) return null;

    return {
      profile: this.mapRow(row),
      secret: row.encrypted_secret ? this.vault.decrypt(row.encrypted_secret) : undefined,
      passphrase: row.encrypted_passphrase
        ? this.vault.decrypt(row.encrypted_passphrase)
        : undefined,
    };
  }
}
