import type { AgentHealthState, SystemSafetyStatus } from '../shared/types.js';

interface AgentMetrics {
  frozen: boolean;
  freezeReason?: string;
  timestamps: number[];
  consecutiveStrikes: number;
  lastActivityAt?: string;
}

/**
 * Protects Linux servers from runaway or misbehaving AI Agents:
 * - Per-agent sliding-window Rate Limiter (commands/minute)
 * - Consecutive Strike Circuit Breaker (auto-freezes agent after repeated blocked/rejected commands)
 * - Global Emergency Kill Switch (immediately freezes all agent execution)
 */
export class AgentCircuitBreaker {
  private readonly agents = new Map<string, AgentMetrics>();
  private globalFrozen = false;
  private globalFreezeReason?: string;

  constructor(
    private readonly maxCommandsPerMinute = 15,
    private readonly strikeThreshold = 3,
  ) {}

  private getOrCreate(agentId: string): AgentMetrics {
    let m = this.agents.get(agentId);
    if (!m) {
      m = { frozen: false, timestamps: [], consecutiveStrikes: 0 };
      this.agents.set(agentId, m);
    }
    return m;
  }

  private pruneOldTimestamps(m: AgentMetrics, now: number): void {
    const cutoff = now - 60_000;
    m.timestamps = m.timestamps.filter((t) => t > cutoff);
  }

  checkAllowed(agentId: string): { allowed: boolean; reason?: string } {
    if (this.globalFrozen) {
      return {
        allowed: false,
        reason: `Hệ thống đang ở trạng thái ĐÓNG BĂNG KHẨN CẤP (Emergency Freeze): ${this.globalFreezeReason ?? 'Do người vận hành kích hoạt.'}`,
      };
    }

    const now = Date.now();
    const m = this.getOrCreate(agentId);
    this.pruneOldTimestamps(m, now);

    if (m.frozen) {
      return {
        allowed: false,
        reason: `Agent '${agentId}' đang bị tạm khóa (Circuit Breaker): ${m.freezeReason ?? 'Vượt ngưỡng an toàn.'}`,
      };
    }

    if (m.timestamps.length >= this.maxCommandsPerMinute) {
      m.frozen = true;
      m.freezeReason = `Vượt giới hạn tốc độ (${this.maxCommandsPerMinute} lệnh/phút).`;
      return {
        allowed: false,
        reason: `Agent '${agentId}' đã bị tự động đóng băng do gọi quá ${this.maxCommandsPerMinute} lệnh/phút.`,
      };
    }

    m.timestamps.push(now);
    m.lastActivityAt = new Date(now).toISOString();
    return { allowed: true };
  }

  recordSuccess(agentId: string): void {
    const m = this.getOrCreate(agentId);
    m.consecutiveStrikes = 0;
    m.lastActivityAt = new Date().toISOString();
  }

  recordStrike(agentId: string, reason: string): { tripped: boolean } {
    const m = this.getOrCreate(agentId);
    m.consecutiveStrikes += 1;
    m.lastActivityAt = new Date().toISOString();
    if (m.consecutiveStrikes >= this.strikeThreshold) {
      m.frozen = true;
      m.freezeReason = `Tự động ngắt sau ${m.consecutiveStrikes} lần vi phạm liên tiếp (${reason}).`;
      return { tripped: true };
    }
    return { tripped: false };
  }

  freezeAgent(agentId: string, reason: string): void {
    const m = this.getOrCreate(agentId);
    m.frozen = true;
    m.freezeReason = reason;
  }

  unfreezeAgent(agentId: string): void {
    const m = this.getOrCreate(agentId);
    m.frozen = false;
    m.freezeReason = undefined;
    m.consecutiveStrikes = 0;
    m.timestamps = [];
  }

  freezeAll(reason = 'Người vận hành kích hoạt Emergency Kill Switch'): void {
    this.globalFrozen = true;
    this.globalFreezeReason = reason;
  }

  unfreezeAll(): void {
    this.globalFrozen = false;
    this.globalFreezeReason = undefined;
    for (const m of this.agents.values()) {
      m.frozen = false;
      m.freezeReason = undefined;
      m.consecutiveStrikes = 0;
      m.timestamps = [];
    }
  }

  getStatus(activeCommandsCount: number, pendingApprovalsCount: number): SystemSafetyStatus {
    const now = Date.now();
    const agentStates: AgentHealthState[] = [];
    for (const [agentId, m] of this.agents.entries()) {
      this.pruneOldTimestamps(m, now);
      agentStates.push({
        agentId,
        frozen: m.frozen,
        freezeReason: m.freezeReason,
        commandsInLastMinute: m.timestamps.length,
        consecutiveStrikes: m.consecutiveStrikes,
        lastActivityAt: m.lastActivityAt,
      });
    }
    return {
      globalFrozen: this.globalFrozen,
      globalFreezeReason: this.globalFreezeReason,
      activeCommandsCount,
      pendingApprovalsCount,
      agents: agentStates,
    };
  }
}
