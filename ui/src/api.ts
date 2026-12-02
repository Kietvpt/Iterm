export interface ServerProfile {
  id: string;
  name: string;
  folder: string;
  host: string;
  port: number;
  username: string;
  authMethod: 'interactive_password' | 'private_key' | 'password' | 'ssh_agent' | 'key_file_path';
  keyFilePath?: string;
  hasStoredSecret: boolean;
  environment: 'prod' | 'staging' | 'dev' | 'lab';
  securityMode: 'PARANOID' | 'STANDARD' | 'RELAXED';
  tags: string[];
  trustedHostFingerprint?: string;
  commandTimeoutMs: number;
  connected?: boolean;
}

export interface PolicyEvaluation {
  decision: 'AUTO_ALLOW' | 'REQUIRE_APPROVAL' | 'HARD_BLOCK';
  riskLevel: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
  reasons: string[];
  matchedRuleId: string;
}

export interface ApprovalRequest {
  id: string;
  commandId: string;
  agentId: string;
  serverId: string;
  serverName: string;
  serverEnvironment: string;
  command: string;
  reason: string;
  evaluation: PolicyEvaluation;
  createdAt: string;
  expiresAt: string;
}

export interface CommandRecord {
  id: string;
  agentId: string;
  serverId: string;
  serverName: string;
  serverEnvironment: string;
  originalCommand: string;
  executedCommand: string;
  reason: string;
  riskLevel: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
  policyDecision: string;
  policyReasons: string[];
  status: string;
  stdout: string;
  stderr: string;
  exitCode: number | null;
  approvedBy?: string;
  rejectionReason?: string;
  durationMs?: number;
  createdAt: string;
}

export interface SystemSafetyStatus {
  globalFrozen: boolean;
  globalFreezeReason?: string;
  activeCommandsCount: number;
  pendingApprovalsCount: number;
  agents: Array<{
    agentId: string;
    frozen: boolean;
    freezeReason?: string;
    commandsInLastMinute: number;
    consecutiveStrikes: number;
  }>;
}

const DEFAULT_API_BASE =
  window.location.port === '5173' ? 'http://127.0.0.1:4747' : window.location.origin;

export function getInitialToken(): string {
  const params = new URLSearchParams(window.location.search);
  const urlToken = params.get('token');
  if (urlToken) {
    sessionStorage.setItem('iterm_session_token', urlToken);
    return urlToken;
  }
  return sessionStorage.getItem('iterm_session_token') || '';
}

export function getApiBase(): string {
  return DEFAULT_API_BASE;
}

export function getWsBase(): string {
  return DEFAULT_API_BASE.replace(/^http/, 'ws');
}

export async function apiFetch<T>(
  path: string,
  token: string,
  init?: RequestInit,
): Promise<T> {
  const res = await fetch(`${DEFAULT_API_BASE}${path}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      'X-Iterm-Token': token,
      ...(init?.headers ?? {}),
    },
  });
  const data = (await res.json()) as T & { error?: string };
  if (!res.ok) {
    throw new Error(data.error || `HTTP ${res.status}`);
  }
  return data;
}
