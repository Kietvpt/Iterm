import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

/**
 * Local SQLite database manager using Node.js built-in `node:sqlite`.
 * Zero native C++ build dependencies — works out-of-the-box on Windows, macOS, and Linux.
 */
export class ItermDatabase {
  public readonly db: DatabaseSync;
  public readonly dbPath: string;

  constructor(dataDir: string) {
    fs.mkdirSync(dataDir, { recursive: true });
    this.dbPath = path.join(dataDir, 'iterm.db');
    this.db = new DatabaseSync(this.dbPath);
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.migrate();
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS servers (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        folder TEXT NOT NULL DEFAULT '',
        host TEXT NOT NULL,
        port INTEGER NOT NULL DEFAULT 22,
        username TEXT NOT NULL,
        auth_method TEXT NOT NULL,
        encrypted_secret TEXT,
        encrypted_passphrase TEXT,
        key_file_path TEXT,
        environment TEXT NOT NULL DEFAULT 'dev',
        security_mode TEXT NOT NULL DEFAULT 'STANDARD',
        tags_json TEXT NOT NULL DEFAULT '[]',
        trusted_host_fingerprint TEXT,
        command_timeout_ms INTEGER NOT NULL DEFAULT 30000,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS audit_logs (
        id TEXT PRIMARY KEY,
        agent_id TEXT NOT NULL,
        server_id TEXT NOT NULL,
        server_name TEXT NOT NULL,
        server_environment TEXT NOT NULL,
        original_command TEXT NOT NULL,
        executed_command TEXT NOT NULL,
        reason TEXT NOT NULL,
        risk_level TEXT NOT NULL,
        policy_decision TEXT NOT NULL,
        policy_reasons_json TEXT NOT NULL DEFAULT '[]',
        status TEXT NOT NULL,
        stdout TEXT NOT NULL DEFAULT '',
        stderr TEXT NOT NULL DEFAULT '',
        exit_code INTEGER,
        approved_by TEXT,
        rejection_reason TEXT,
        started_at TEXT,
        finished_at TEXT,
        duration_ms INTEGER,
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_audit_created_at ON audit_logs(created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_audit_server_id ON audit_logs(server_id);
      CREATE INDEX IF NOT EXISTS idx_audit_agent_id ON audit_logs(agent_id);
      CREATE INDEX IF NOT EXISTS idx_audit_status ON audit_logs(status);
    `);

    // Safe forward migration for existing local databases created before folders
    const cols = this.db.prepare('PRAGMA table_info(servers)').all() as Array<{ name: string }>;
    if (!cols.some((c) => c.name === 'folder')) {
      this.db.exec("ALTER TABLE servers ADD COLUMN folder TEXT NOT NULL DEFAULT ''");
    }
  }

  close(): void {
    this.db.close();
  }
}
