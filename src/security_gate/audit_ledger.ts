import type { DatabaseSync } from 'node:sqlite';
import type {
  CommandExecutionStatus,
  CommandRecord,
  PolicyDecision,
  RiskLevel,
  ServerEnvironment,
} from '../shared/types.js';
import { SecretRedactor } from './vault.js';

interface AuditRow {
  id: string;
  agent_id: string;
  server_id: string;
  server_name: string;
  server_environment: ServerEnvironment;
  original_command: string;
  executed_command: string;
  reason: string;
  risk_level: RiskLevel;
  policy_decision: PolicyDecision;
  policy_reasons_json: string;
  status: CommandExecutionStatus;
  stdout: string;
  stderr: string;
  exit_code: number | null;
  approved_by: string | null;
  rejection_reason: string | null;
  started_at: string | null;
  finished_at: string | null;
  duration_ms: number | null;
  created_at: string;
}

/**
 * Persistent SQLite Audit Ledger recording every AI Agent interaction.
 * Automatically applies SecretRedactor to stdout/stderr before storage.
 */
export class AuditLedgerRepository {
  constructor(private readonly db: DatabaseSync) {}

  private mapRow(row: AuditRow): CommandRecord {
    let policyReasons: string[] = [];
    try {
      policyReasons = JSON.parse(row.policy_reasons_json) as string[];
    } catch {
      policyReasons = [];
    }
    return {
      id: row.id,
      agentId: row.agent_id,
      serverId: row.server_id,
      serverName: row.server_name,
      serverEnvironment: row.server_environment,
      originalCommand: row.original_command,
      executedCommand: row.executed_command,
      reason: row.reason,
      riskLevel: row.risk_level,
      policyDecision: row.policy_decision,
      policyReasons,
      status: row.status,
      stdout: row.stdout,
      stderr: row.stderr,
      exitCode: row.exit_code,
      approvedBy: row.approved_by ?? undefined,
      rejectionReason: row.rejection_reason ?? undefined,
      startedAt: row.started_at ?? undefined,
      finishedAt: row.finished_at ?? undefined,
      durationMs: row.duration_ms ?? undefined,
      createdAt: row.created_at,
    };
  }

  insert(record: CommandRecord): void {
    this.db
      .prepare(`
        INSERT INTO audit_logs (
          id, agent_id, server_id, server_name, server_environment,
          original_command, executed_command, reason,
          risk_level, policy_decision, policy_reasons_json,
          status, stdout, stderr, exit_code,
          approved_by, rejection_reason, started_at, finished_at, duration_ms, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        record.id,
        record.agentId,
        record.serverId,
        record.serverName,
        record.serverEnvironment,
        SecretRedactor.redact(record.originalCommand),
        SecretRedactor.redact(record.executedCommand),
        record.reason,
        record.riskLevel,
        record.policyDecision,
        JSON.stringify(record.policyReasons),
        record.status,
        SecretRedactor.redact(record.stdout),
        SecretRedactor.redact(record.stderr),
        record.exitCode,
        record.approvedBy ?? null,
        record.rejectionReason ?? null,
        record.startedAt ?? null,
        record.finishedAt ?? null,
        record.durationMs ?? null,
        record.createdAt,
      );
  }

  update(
    id: string,
    patch: Partial<
      Pick<
        CommandRecord,
        | 'executedCommand'
        | 'status'
        | 'stdout'
        | 'stderr'
        | 'exitCode'
        | 'approvedBy'
        | 'rejectionReason'
        | 'startedAt'
        | 'finishedAt'
        | 'durationMs'
      >
    >,
  ): CommandRecord | null {
    const existing = this.getById(id);
    if (!existing) return null;

    const merged: CommandRecord = {
      ...existing,
      ...patch,
      executedCommand:
        patch.executedCommand !== undefined
          ? SecretRedactor.redact(patch.executedCommand)
          : existing.executedCommand,
      stdout: patch.stdout !== undefined ? SecretRedactor.redact(patch.stdout) : existing.stdout,
      stderr: patch.stderr !== undefined ? SecretRedactor.redact(patch.stderr) : existing.stderr,
    };

    this.db
      .prepare(`
        UPDATE audit_logs SET
          executed_command = ?, status = ?, stdout = ?, stderr = ?, exit_code = ?,
          approved_by = ?, rejection_reason = ?, started_at = ?, finished_at = ?, duration_ms = ?
        WHERE id = ?
      `)
      .run(
        merged.executedCommand,
        merged.status,
        merged.stdout,
        merged.stderr,
        merged.exitCode,
        merged.approvedBy ?? null,
        merged.rejectionReason ?? null,
        merged.startedAt ?? null,
        merged.finishedAt ?? null,
        merged.durationMs ?? null,
        id,
      );

    return merged;
  }

  getById(id: string): CommandRecord | null {
    const row = this.db.prepare('SELECT * FROM audit_logs WHERE id = ?').get(id) as unknown as
      | AuditRow
      | undefined;
    return row ? this.mapRow(row) : null;
  }

  query(filters?: {
    serverId?: string;
    agentId?: string;
    status?: CommandExecutionStatus;
    limit?: number;
  }): CommandRecord[] {
    const conditions: string[] = [];
    const params: Array<string | number> = [];

    if (filters?.serverId) {
      conditions.push('server_id = ?');
      params.push(filters.serverId);
    }
    if (filters?.agentId) {
      conditions.push('agent_id = ?');
      params.push(filters.agentId);
    }
    if (filters?.status) {
      conditions.push('status = ?');
      params.push(filters.status);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const limit = Math.min(Math.max(filters?.limit ?? 100, 1), 500);
    params.push(limit);

    const rows = this.db
      .prepare(`SELECT * FROM audit_logs ${whereClause} ORDER BY created_at DESC LIMIT ?`)
      .all(...params) as unknown as AuditRow[];

    return rows.map((r) => this.mapRow(r));
  }
}
