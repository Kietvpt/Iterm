import crypto from 'node:crypto';
import type {
  ApprovalRequest,
  ApprovalResolution,
  CommandRecord,
  RealtimeEvent,
  SystemSafetyStatus,
} from '../shared/types.js';
import type { ServerInventoryService } from '../server_core/inventory.js';
import type { ServerTransport } from '../server_core/ssh_pool.js';
import type { CommandPolicyEvaluator } from '../security_gate/policy_engine.js';
import type { AgentCircuitBreaker } from '../security_gate/circuit_breaker.js';
import type { ApprovalQueueService } from '../security_gate/approval_queue.js';
import type { AuditLedgerRepository } from '../security_gate/audit_ledger.js';
import { SecretRedactor } from '../security_gate/vault.js';

export type EventPublisher = (event: RealtimeEvent) => void;

/**
 * Central Zero-Trust Command Execution Orchestrator.
 * Every AI Agent command MUST pass through:
 * CircuitBreaker -> PolicyEvaluator -> (Optional ApprovalQueue) -> ServerTransport -> AuditLedger.
 */
export class CommandOrchestrator {
  private readonly listeners = new Set<EventPublisher>();

  constructor(
    public readonly inventory: ServerInventoryService,
    public readonly transport: ServerTransport,
    public readonly policy: CommandPolicyEvaluator,
    public readonly circuitBreaker: AgentCircuitBreaker,
    public readonly approvals: ApprovalQueueService,
    public readonly audit: AuditLedgerRepository,
  ) {}

  subscribe(listener: EventPublisher): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit<T>(type: RealtimeEvent['type'], payload: T): void {
    const event: RealtimeEvent<T> = {
      type,
      timestamp: new Date().toISOString(),
      payload,
    };
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch {
        // isolate subscriber errors
      }
    }
  }

  getSafetyStatus(activeCommandsCount = 0): SystemSafetyStatus {
    return this.circuitBreaker.getStatus(activeCommandsCount, this.approvals.getPendingCount());
  }

  emergencyKillAll(reason = 'Người vận hành kích hoạt Emergency Kill Switch'): {
    killedCommands: number;
    rejectedApprovals: number;
  } {
    this.circuitBreaker.freezeAll(reason);
    const rejectedApprovals = this.approvals.rejectAllPending(reason);
    const killedCommands = this.transport.killAllCommands();
    this.emit('SAFETY_STATUS_CHANGED', this.getSafetyStatus(0));
    return { killedCommands, rejectedApprovals };
  }

  unfreezeAll(): void {
    this.circuitBreaker.unfreezeAll();
    this.emit('SAFETY_STATUS_CHANGED', this.getSafetyStatus(0));
  }

  unfreezeAgent(agentId: string): void {
    this.circuitBreaker.unfreezeAgent(agentId);
    this.emit('SAFETY_STATUS_CHANGED', this.getSafetyStatus(0));
  }

  resolveApproval(approvalId: string, resolution: ApprovalResolution): ApprovalRequest | null {
    const req = this.approvals.resolveApproval(approvalId, resolution);
    if (!req) return null;
    if (resolution.decision === 'FREEZE_AGENT') {
      this.circuitBreaker.freezeAgent(
        req.agentId,
        resolution.rejectionReason || 'Người vận hành đã đóng băng Agent từ hàng đợi duyệt.',
      );
      this.emit('SAFETY_STATUS_CHANGED', this.getSafetyStatus(0));
    }
    this.emit('APPROVAL_RESOLVED', { approvalId, commandId: req.commandId, resolution });
    return req;
  }

  async executeAgentCommand(params: {
    agentId: string;
    serverId: string;
    command: string;
    reason: string;
    timeoutMs?: number;
  }): Promise<CommandRecord> {
    const server = this.inventory.getServer(params.serverId);
    if (!server) {
      throw new Error(`Không tìm thấy máy chủ với ID: ${params.serverId}`);
    }

    const commandId = `cmd_${crypto.randomBytes(6).toString('hex')}`;
    const now = new Date().toISOString();

    // 1. Circuit Breaker & Rate Limiter
    const health = this.circuitBreaker.checkAllowed(params.agentId);
    if (!health.allowed) {
      const blockedRecord: CommandRecord = {
        id: commandId,
        agentId: params.agentId,
        serverId: server.id,
        serverName: server.name,
        serverEnvironment: server.environment,
        originalCommand: params.command,
        executedCommand: params.command,
        reason: params.reason,
        riskLevel: 'HIGH',
        policyDecision: 'HARD_BLOCK',
        policyReasons: [health.reason ?? 'Agent bị tạm khóa bởi Circuit Breaker.'],
        status: 'CIRCUIT_BLOCKED',
        stdout: '',
        stderr: health.reason ?? 'Blocked by Circuit Breaker',
        exitCode: 126,
        rejectionReason: health.reason,
        finishedAt: now,
        durationMs: 0,
        createdAt: now,
      };
      this.audit.insert(blockedRecord);
      this.emit('COMMAND_CREATED', blockedRecord);
      this.emit('SAFETY_STATUS_CHANGED', this.getSafetyStatus(0));
      return blockedRecord;
    }

    // 2. Default-Deny Policy Evaluation
    const evaluation = this.policy.evaluate(params.command, server);

    if (evaluation.decision === 'HARD_BLOCK') {
      this.circuitBreaker.recordStrike(params.agentId, evaluation.matchedRuleId);
      const record: CommandRecord = {
        id: commandId,
        agentId: params.agentId,
        serverId: server.id,
        serverName: server.name,
        serverEnvironment: server.environment,
        originalCommand: params.command,
        executedCommand: params.command,
        reason: params.reason,
        riskLevel: evaluation.riskLevel,
        policyDecision: evaluation.decision,
        policyReasons: evaluation.reasons,
        status: 'HARD_BLOCKED',
        stdout: '',
        stderr: `[HARD_BLOCKED] ${evaluation.reasons.join(' ')}`,
        exitCode: 126,
        rejectionReason: evaluation.reasons.join(' '),
        finishedAt: now,
        durationMs: 0,
        createdAt: now,
      };
      this.audit.insert(record);
      this.emit('COMMAND_CREATED', record);
      this.emit('SAFETY_STATUS_CHANGED', this.getSafetyStatus(0));
      return record;
    }

    let finalCommand = params.command;
    let approvedBy: string | undefined = evaluation.decision === 'AUTO_ALLOW' ? 'AUTO_POLICY' : undefined;

    const initialRecord: CommandRecord = {
      id: commandId,
      agentId: params.agentId,
      serverId: server.id,
      serverName: server.name,
      serverEnvironment: server.environment,
      originalCommand: params.command,
      executedCommand: params.command,
      reason: params.reason,
      riskLevel: evaluation.riskLevel,
      policyDecision: evaluation.decision,
      policyReasons: evaluation.reasons,
      status: evaluation.decision === 'REQUIRE_APPROVAL' ? 'PENDING_APPROVAL' : 'APPROVED',
      stdout: '',
      stderr: '',
      exitCode: null,
      approvedBy,
      createdAt: now,
    };

    this.audit.insert(initialRecord);
    this.emit('COMMAND_CREATED', initialRecord);

    // 3. Human-in-the-Loop Approval Gate if required
    if (evaluation.decision === 'REQUIRE_APPROVAL') {
      const resolution = await this.approvals.requestApproval(
        {
          commandId,
          agentId: params.agentId,
          server,
          command: params.command,
          reason: params.reason,
          evaluation,
        },
        (req) => {
          this.emit('APPROVAL_REQUIRED', req);
          this.emit('SAFETY_STATUS_CHANGED', this.getSafetyStatus(0));
        },
      );

      if (resolution.decision === 'REJECT' || resolution.decision === 'FREEZE_AGENT') {
        if (resolution.decision === 'REJECT') {
          this.circuitBreaker.recordStrike(params.agentId, 'REJECTED_BY_OPERATOR');
        }
        const rejected = this.audit.update(commandId, {
          status: 'REJECTED',
          approvedBy: resolution.resolvedBy,
          rejectionReason: resolution.rejectionReason ?? 'Bị người vận hành từ chối.',
          stderr: `[REJECTED] ${resolution.rejectionReason ?? 'Bị người vận hành từ chối.'}`,
          exitCode: 126,
          finishedAt: new Date().toISOString(),
          durationMs: 0,
        })!;
        this.emit('COMMAND_UPDATED', rejected);
        this.emit('SAFETY_STATUS_CHANGED', this.getSafetyStatus(0));
        return rejected;
      }

      approvedBy = resolution.resolvedBy ?? 'Master';
      if (resolution.decision === 'EDIT_AND_APPROVE' && resolution.editedCommand?.trim()) {
        finalCommand = resolution.editedCommand.trim();
        // Re-check Hard-Block even on edited commands to prevent accidental catastrophic typos
        const recheck = this.policy.evaluate(finalCommand, server);
        if (recheck.decision === 'HARD_BLOCK') {
          const blocked = this.audit.update(commandId, {
            executedCommand: finalCommand,
            status: 'HARD_BLOCKED',
            rejectionReason: recheck.reasons.join(' '),
            stderr: `[HARD_BLOCKED] ${recheck.reasons.join(' ')}`,
            exitCode: 126,
            finishedAt: new Date().toISOString(),
          })!;
          this.emit('COMMAND_UPDATED', blocked);
          return blocked;
        }
      }

      const approvedRec = this.audit.update(commandId, {
        executedCommand: finalCommand,
        status: resolution.decision === 'EDIT_AND_APPROVE' ? 'EDITED_AND_APPROVED' : 'APPROVED',
        approvedBy,
      })!;
      this.emit('COMMAND_UPDATED', approvedRec);
    }

    // 4. Execute over ServerTransport (SSH2) with live redacted streaming
    const runningRec = this.audit.update(commandId, {
      status: 'RUNNING',
      startedAt: new Date().toISOString(),
    })!;
    this.emit('COMMAND_UPDATED', runningRec);

    try {
      const result = await this.transport.execCommand(commandId, server.id, finalCommand, {
        timeoutMs: params.timeoutMs ?? server.commandTimeoutMs,
        onStdout: (chunk) => {
          this.emit('COMMAND_STREAM', {
            commandId,
            stream: 'stdout',
            chunk: SecretRedactor.redact(chunk),
          });
        },
        onStderr: (chunk) => {
          this.emit('COMMAND_STREAM', {
            commandId,
            stream: 'stderr',
            chunk: SecretRedactor.redact(chunk),
          });
        },
      });

      const finalStatus = result.killed
        ? 'KILLED'
        : result.timedOut
          ? 'TIMED_OUT'
          : result.exitCode === 0
            ? 'COMPLETED'
            : 'FAILED';

      if (finalStatus === 'COMPLETED') {
        this.circuitBreaker.recordSuccess(params.agentId);
      }

      const completed = this.audit.update(commandId, {
        status: finalStatus,
        stdout: result.stdout,
        stderr: result.stderr,
        exitCode: result.exitCode,
        finishedAt: new Date().toISOString(),
        durationMs: result.durationMs,
      })!;
      this.emit('COMMAND_UPDATED', completed);
      this.emit('SAFETY_STATUS_CHANGED', this.getSafetyStatus(0));
      return completed;
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      const failed = this.audit.update(commandId, {
        status: 'FAILED',
        stderr: errMsg,
        exitCode: 1,
        finishedAt: new Date().toISOString(),
      })!;
      this.emit('COMMAND_UPDATED', failed);
      this.emit('SAFETY_STATUS_CHANGED', this.getSafetyStatus(0));
      return failed;
    }
  }
}
