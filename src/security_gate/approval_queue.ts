import crypto from 'node:crypto';
import type {
  ApprovalRequest,
  ApprovalResolution,
  PolicyEvaluation,
  ServerProfile,
} from '../shared/types.js';

interface PendingEntry {
  request: ApprovalRequest;
  resolve: (resolution: ApprovalResolution) => void;
  timer: NodeJS.Timeout;
}

/**
 * Human-in-the-Loop Approval Queue.
 * Holds agent command execution promises until the operator approves, edits, rejects,
 * freezes the agent, or the approval window expires.
 */
export class ApprovalQueueService {
  private readonly pending = new Map<string, PendingEntry>();

  constructor(private readonly defaultTimeoutMs = 180_000) {}

  listPending(): ApprovalRequest[] {
    return Array.from(this.pending.values()).map((entry) => entry.request);
  }

  getPendingCount(): number {
    return this.pending.size;
  }

  requestApproval(
    params: {
      commandId: string;
      agentId: string;
      server: ServerProfile;
      command: string;
      reason: string;
      evaluation: PolicyEvaluation;
      timeoutMs?: number;
    },
    onCreated?: (req: ApprovalRequest) => void,
  ): Promise<ApprovalResolution> {
    const id = `apr_${crypto.randomBytes(6).toString('hex')}`;
    const now = Date.now();
    const ttl = params.timeoutMs ?? this.defaultTimeoutMs;
    const request: ApprovalRequest = {
      id,
      commandId: params.commandId,
      agentId: params.agentId,
      serverId: params.server.id,
      serverName: params.server.name,
      serverEnvironment: params.server.environment,
      command: params.command,
      reason: params.reason,
      evaluation: params.evaluation,
      createdAt: new Date(now).toISOString(),
      expiresAt: new Date(now + ttl).toISOString(),
    };

    return new Promise<ApprovalResolution>((resolve) => {
      const timer = setTimeout(() => {
        if (!this.pending.has(id)) return;
        this.pending.delete(id);
        resolve({
          decision: 'REJECT',
          rejectionReason: 'Yêu cầu duyệt lệnh đã hết thời gian chờ (Timeout).',
          resolvedBy: 'SYSTEM_TIMEOUT',
        });
      }, ttl);

      this.pending.set(id, { request, resolve, timer });
      onCreated?.(request);
    });
  }

  resolveApproval(approvalId: string, resolution: ApprovalResolution): ApprovalRequest | null {
    const entry = this.pending.get(approvalId);
    if (!entry) return null;
    clearTimeout(entry.timer);
    this.pending.delete(approvalId);
    entry.resolve({
      ...resolution,
      resolvedBy: resolution.resolvedBy ?? 'Master',
    });
    return entry.request;
  }

  rejectAllPending(reason: string): number {
    let count = 0;
    for (const [id, entry] of this.pending.entries()) {
      clearTimeout(entry.timer);
      this.pending.delete(id);
      entry.resolve({
        decision: 'REJECT',
        rejectionReason: reason,
        resolvedBy: 'EMERGENCY_KILL_SWITCH',
      });
      count++;
    }
    return count;
  }
}
