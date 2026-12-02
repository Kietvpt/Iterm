import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ItermDatabase } from './server_core/database.js';
import { SecretVault } from './security_gate/vault.js';
import { ServerInventoryService } from './server_core/inventory.js';
import { SshSessionManager } from './server_core/ssh_pool.js';
import { CommandPolicyEvaluator } from './security_gate/policy_engine.js';
import { AgentCircuitBreaker } from './security_gate/circuit_breaker.js';
import { ApprovalQueueService } from './security_gate/approval_queue.js';
import { AuditLedgerRepository } from './security_gate/audit_ledger.js';
import { CommandOrchestrator } from './agent_bridge/command_orchestrator.js';
import { createLocalControlServer } from './agent_bridge/event_bus.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..');

const port = Number(process.env.ITERM_PORT ?? 4747);
const dataDir = path.resolve(projectRoot, process.env.ITERM_DATA_DIR ?? './data');
const sessionToken = process.env.ITERM_SESSION_TOKEN || crypto.randomBytes(24).toString('hex');
const maxCmdPerMin = Number(process.env.ITERM_MAX_COMMANDS_PER_MINUTE ?? 15);
const circuitStrikes = Number(process.env.ITERM_CIRCUIT_BREAKER_STRIKES ?? 3);
const approvalTimeoutMs = Number(process.env.ITERM_APPROVAL_TIMEOUT_MS ?? 180_000);

const database = new ItermDatabase(dataDir);
const vault = new SecretVault(dataDir, process.env.ITERM_VAULT_PASSPHRASE);
const inventory = new ServerInventoryService(database.db, vault);
const sshManager = new SshSessionManager(inventory);
const policy = new CommandPolicyEvaluator();
const circuitBreaker = new AgentCircuitBreaker(maxCmdPerMin, circuitStrikes);
const approvals = new ApprovalQueueService(approvalTimeoutMs);
const audit = new AuditLedgerRepository(database.db);

const orchestrator = new CommandOrchestrator(
  inventory,
  sshManager,
  policy,
  circuitBreaker,
  approvals,
  audit,
);

const controlServer = createLocalControlServer({
  port,
  sessionToken,
  orchestrator,
  sshManager,
  uiDistDir: path.join(projectRoot, 'ui', 'dist'),
});

await controlServer.start();

console.log('\n==============================================================');
console.log('  ITERM — Local-First Zero-Trust Linux Control Plane');
console.log('==============================================================');
console.log(`  Bind Address  : http://127.0.0.1:${port} (Localhost ONLY)`);
console.log(`  Studio UI URL : http://127.0.0.1:${port}/?token=${sessionToken}`);
console.log(`  MCP Endpoint  : http://127.0.0.1:${port}/mcp (Header: X-Iterm-Token)`);
console.log(`  Data Vault    : ${dataDir}`);
console.log('==============================================================\n');

const shutdown = async () => {
  console.log('\n[Iterm] Đang đóng an toàn các kết nối SSH và cơ sở dữ liệu...');
  await controlServer.stop();
  database.close();
  process.exit(0);
};

process.on('SIGINT', () => void shutdown());
process.on('SIGTERM', () => void shutdown());
