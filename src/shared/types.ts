/**
 * Shared Domain Types & Extension Contracts for Iterm.
 * Designed for clean separation across the 4 O-DDD domains and future community plugins.
 */

export type ServerEnvironment = 'prod' | 'staging' | 'dev' | 'lab';

/**
 * Approval policy mode per server:
 * - PARANOID: 100% of agent commands require explicit human approval (recommended for prod).
 * - STANDARD: Strict read-only allowlisted commands auto-run; all others require approval.
 * - RELAXED: Same as STANDARD with broader read-only diagnostics; still enforces Hard-Block.
 */
export type ServerSecurityMode = 'PARANOID' | 'STANDARD' | 'RELAXED';

export type AuthMethod = 'interactive_password' | 'private_key' | 'password' | 'ssh_agent' | 'key_file_path';

export interface ServerProfile {
  id: string;
  name: string;
  folder: string;
  host: string;
  port: number;
  username: string;
  authMethod: AuthMethod;
  /** Path to local SSH private key file when authMethod === 'key_file_path' */
  keyFilePath?: string;
  /** Whether encrypted secret (private key content or password) is stored in Vault */
  hasStoredSecret: boolean;
  environment: ServerEnvironment;
  securityMode: ServerSecurityMode;
  tags: string[];
  /** Trusted SHA-256 host key fingerprint (TOFU / known_hosts verification) */
  trustedHostFingerprint?: string;
  /** Per-server command timeout override in ms */
  commandTimeoutMs: number;
  createdAt: string;
  updatedAt: string;
}

export interface CreateServerInput {
  name: string;
  folder?: string;
  host: string;
  port?: number;
  username: string;
  authMethod: AuthMethod;
  /** Plaintext secret (password or PEM private key) encrypted immediately by SecretVault */
  secret?: string;
  passphrase?: string;
  keyFilePath?: string;
  environment?: ServerEnvironment;
  securityMode?: ServerSecurityMode;
  tags?: string[];
  commandTimeoutMs?: number;
}

export type RiskLevel = 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';

export type PolicyDecision = 'AUTO_ALLOW' | 'REQUIRE_APPROVAL' | 'HARD_BLOCK';

export interface PolicyEvaluation {
  decision: PolicyDecision;
  riskLevel: RiskLevel;
  reasons: string[];
  matchedRuleId: string;
  parsedBaseCommands: string[];
  hasShellOperators: boolean;
}

/**
 * Extensible Policy Rule contract — community contributors can register custom rules.
 */
export interface CustomPolicyRule {
  id: string;
  description: string;
  evaluate: (command: string, server: ServerProfile) => PolicyEvaluation | null;
}

export type CommandExecutionStatus =
  | 'PENDING_APPROVAL'
  | 'APPROVED'
  | 'EDITED_AND_APPROVED'
  | 'RUNNING'
  | 'COMPLETED'
  | 'FAILED'
  | 'REJECTED'
  | 'HARD_BLOCKED'
  | 'CIRCUIT_BLOCKED'
  | 'TIMED_OUT'
  | 'KILLED';

export interface CommandRecord {
  id: string;
  agentId: string;
  serverId: string;
  serverName: string;
  serverEnvironment: ServerEnvironment;
  originalCommand: string;
  executedCommand: string;
  reason: string;
  riskLevel: RiskLevel;
  policyDecision: PolicyDecision;
  policyReasons: string[];
  status: CommandExecutionStatus;
  stdout: string;
  stderr: string;
  exitCode: number | null;
  approvedBy?: string;
  rejectionReason?: string;
  startedAt?: string;
  finishedAt?: string;
  durationMs?: number;
  createdAt: string;
}

export interface ApprovalRequest {
  id: string;
  commandId: string;
  agentId: string;
  serverId: string;
  serverName: string;
  serverEnvironment: ServerEnvironment;
  command: string;
  reason: string;
  evaluation: PolicyEvaluation;
  createdAt: string;
  expiresAt: string;
}

export interface ApprovalResolution {
  decision: 'APPROVE' | 'EDIT_AND_APPROVE' | 'REJECT' | 'FREEZE_AGENT';
  editedCommand?: string;
  rejectionReason?: string;
  resolvedBy?: string;
}

export interface AgentHealthState {
  agentId: string;
  frozen: boolean;
  freezeReason?: string;
  commandsInLastMinute: number;
  consecutiveStrikes: number;
  lastActivityAt?: string;
}

export interface SystemSafetyStatus {
  globalFrozen: boolean;
  globalFreezeReason?: string;
  activeCommandsCount: number;
  pendingApprovalsCount: number;
  agents: AgentHealthState[];
}

export interface CommandExecResult {
  stdout: string;
  stderr: string;
  exitCode: number;
  timedOut: boolean;
  killed: boolean;
  durationMs: number;
}

export type RealtimeEventType =
  | 'COMMAND_CREATED'
  | 'COMMAND_UPDATED'
  | 'COMMAND_STREAM'
  | 'APPROVAL_REQUIRED'
  | 'APPROVAL_RESOLVED'
  | 'SAFETY_STATUS_CHANGED'
  | 'SERVER_STATUS_CHANGED';

export interface RealtimeEvent<T = unknown> {
  type: RealtimeEventType;
  timestamp: string;
  payload: T;
}
