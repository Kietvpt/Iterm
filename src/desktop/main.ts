import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import electron, { type BrowserWindow as BrowserWindowType } from 'electron';
const { app, BrowserWindow, Notification, shell, ipcMain } = electron;
import { ItermDatabase } from '../server_core/database.js';
import { SecretVault } from '../security_gate/vault.js';
import { ServerInventoryService } from '../server_core/inventory.js';
import { SshSessionManager } from '../server_core/ssh_pool.js';
import { CommandPolicyEvaluator } from '../security_gate/policy_engine.js';
import { AgentCircuitBreaker } from '../security_gate/circuit_breaker.js';
import { ApprovalQueueService } from '../security_gate/approval_queue.js';
import { AuditLedgerRepository } from '../security_gate/audit_ledger.js';
import { CommandOrchestrator } from '../agent_bridge/command_orchestrator.js';
import { createLocalControlServer } from '../agent_bridge/event_bus.js';
import type { ApprovalRequest } from '../shared/types.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '../..');

let mainWindow: BrowserWindowType | null = null;
let cleanupFn: (() => Promise<void>) | null = null;

// Single-instance lock so opening Iterm twice focuses the existing desktop app
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });
}

async function bootstrapDesktopApp(): Promise<void> {
  const port = Number(process.env.ITERM_PORT ?? 4747);
  const dataDir = app.isPackaged
    ? path.join(app.getPath('userData'), 'data')
    : path.resolve(projectRoot, process.env.ITERM_DATA_DIR ?? './data');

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

  // Native OS Notification when an AI Agent requests approval for a risky command
  const unsubscribeNotif = orchestrator.subscribe((event) => {
    if (event.type === 'APPROVAL_REQUIRED' && Notification.isSupported()) {
      const req = event.payload as ApprovalRequest;
      const notif = new Notification({
        title: `Iterm — Cần duyệt lệnh (${req.evaluation.riskLevel} RISK)`,
        body: `[${req.agentId} → ${req.serverName}] ${req.command}`,
        urgency: req.evaluation.riskLevel === 'CRITICAL' ? 'critical' : 'normal',
      });
      notif.on('click', () => {
        if (mainWindow) {
          if (mainWindow.isMinimized()) mainWindow.restore();
          mainWindow.show();
          mainWindow.focus();
        }
      });
      notif.show();
    }
  });

  const uiDistDir = path.join(projectRoot, 'ui', 'dist');
  const controlServer = createLocalControlServer({
    port,
    sessionToken,
    orchestrator,
    sshManager,
    uiDistDir,
  });

  await controlServer.start();

  console.log('\n==============================================================');
  console.log('  ITERM DESKTOP APP — Local-First Zero-Trust Control Plane');
  console.log('==============================================================');
  console.log(`  MCP Endpoint  : http://127.0.0.1:${port}/mcp`);
  console.log(`  Session Token : ${sessionToken}`);
  console.log(`  Data Vault    : ${dataDir}`);
  console.log('==============================================================\n');

  cleanupFn = async () => {
    unsubscribeNotif();
    await controlServer.stop();
    database.close();
  };

  mainWindow = new BrowserWindow({
    width: 1440,
    height: 880,
    minWidth: 1024,
    minHeight: 680,
    title: 'Iterm — Zero-Trust Linux & AI Agent Control App',
    icon: path.join(projectRoot, 'assets', process.platform === 'win32' ? 'icon.ico' : 'icon.png'),
    backgroundColor: '#10131a',
    frame: false,
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      preload: path.join(projectRoot, 'src', 'desktop', 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  ipcMain.removeHandler('window:minimize');
  ipcMain.removeHandler('window:toggle-maximize');
  ipcMain.removeHandler('window:close');

  ipcMain.handle('window:minimize', () => {
    mainWindow?.minimize();
  });

  ipcMain.handle('window:toggle-maximize', () => {
    if (!mainWindow) return false;
    if (mainWindow.isMaximized()) {
      mainWindow.unmaximize();
      return false;
    }
    mainWindow.maximize();
    return true;
  });

  ipcMain.handle('window:close', () => {
    mainWindow?.close();
  });

  // Prevent opening arbitrary external links inside the Electron window
  mainWindow.webContents.setWindowOpenHandler(({ url }: { url: string }) => {
    void shell.openExternal(url);
    return { action: 'deny' };
  });

  mainWindow.once('ready-to-show', () => {
    mainWindow?.show();
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  const isDevVite = process.env.ITERM_DEV_UI === '1';
  const targetUrl = isDevVite
    ? `http://127.0.0.1:5173/?token=${encodeURIComponent(sessionToken)}`
    : `http://127.0.0.1:${port}/?token=${encodeURIComponent(sessionToken)}`;

  await mainWindow.loadURL(targetUrl);
}

app.whenReady().then(() => {
  void bootstrapDesktopApp();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('before-quit', () => {
  if (cleanupFn) {
    const fn = cleanupFn;
    cleanupFn = null;
    void fn();
  }
});
