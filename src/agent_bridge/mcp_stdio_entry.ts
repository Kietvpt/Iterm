import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ItermDatabase } from '../server_core/database.js';
import { SecretVault } from '../security_gate/vault.js';
import { ServerInventoryService } from '../server_core/inventory.js';
import { SshSessionManager } from '../server_core/ssh_pool.js';
import { CommandPolicyEvaluator } from '../security_gate/policy_engine.js';
import { AgentCircuitBreaker } from '../security_gate/circuit_breaker.js';
import { ApprovalQueueService } from '../security_gate/approval_queue.js';
import { AuditLedgerRepository } from '../security_gate/audit_ledger.js';
import { CommandOrchestrator } from './command_orchestrator.js';
import { createItermMcpServer } from './mcp_server.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '../..');
const dataDir = path.resolve(projectRoot, process.env.ITERM_DATA_DIR ?? './data');

const database = new ItermDatabase(dataDir);
const vault = new SecretVault(dataDir, process.env.ITERM_VAULT_PASSPHRASE);
const inventory = new ServerInventoryService(database.db, vault);
const sshManager = new SshSessionManager(inventory);
const policy = new CommandPolicyEvaluator();
const circuitBreaker = new AgentCircuitBreaker();
const approvals = new ApprovalQueueService();
const audit = new AuditLedgerRepository(database.db);

const orchestrator = new CommandOrchestrator(
  inventory,
  sshManager,
  policy,
  circuitBreaker,
  approvals,
  audit,
);

const mcpServer = createItermMcpServer(orchestrator);
const transport = new StdioServerTransport();
await mcpServer.connect(transport);
