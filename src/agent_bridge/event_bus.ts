import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import express, { type NextFunction, type Request, type Response } from 'express';
import { WebSocketServer, WebSocket } from 'ws';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import type { CommandOrchestrator } from './command_orchestrator.js';
import type { SshSessionManager, InteractivePtyHandle } from '../server_core/ssh_pool.js';
import { createItermMcpServer } from './mcp_server.js';
import type { ApprovalResolution, CreateServerInput, ServerSecurityMode } from '../shared/types.js';

export interface LocalControlServerOptions {
  port: number;
  sessionToken: string;
  orchestrator: CommandOrchestrator;
  sshManager: SshSessionManager;
  uiDistDir?: string;
}

/**
 * Local-First HTTP + WebSocket + MCP Control Server.
 * Security hardening:
 * - Strictly binds to 127.0.0.1 ONLY (never 0.0.0.0)
 * - Validates Origin header to prevent DNS Rebinding & cross-site localhost attacks
 * - Enforces X-Iterm-Token (or ?token= for WebSocket) on all API & MCP routes
 */
export function createLocalControlServer(opts: LocalControlServerOptions): {
  server: http.Server;
  start: () => Promise<void>;
  stop: () => Promise<void>;
} {
  const app = express();
  app.use(express.json({ limit: '1mb' }));

  const allowedOrigins = new Set([
    `http://127.0.0.1:${opts.port}`,
    `http://localhost:${opts.port}`,
    'http://127.0.0.1:5173',
    'http://localhost:5173',
  ]);

  // Strict Origin & CORS guard for localhost development & DNS rebinding protection
  app.use((req: Request, res: Response, next: NextFunction) => {
    const origin = req.headers.origin;
    if (origin) {
      if (!allowedOrigins.has(origin)) {
        res.status(403).json({ error: 'Blocked by Iterm Localhost Origin Guard' });
        return;
      }
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Iterm-Token, Mcp-Session-Id');
    }
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  // Token authentication middleware for all /api/* and /mcp routes
  const requireToken = (req: Request, res: Response, next: NextFunction) => {
    const headerToken = req.headers['x-iterm-token'];
    const queryToken = typeof req.query.token === 'string' ? req.query.token : undefined;
    const provided = Array.isArray(headerToken) ? headerToken[0] : (headerToken ?? queryToken);
    if (provided !== opts.sessionToken) {
      res.status(401).json({ error: 'Unauthorized: thiếu hoặc sai X-Iterm-Token.' });
      return;
    }
    next();
  };

  // Public health endpoint (no sensitive info)
  app.get('/health', (_req, res) => {
    res.json({ status: 'ok', product: 'Iterm', mode: 'local-first' });
  });

  // ---- Server Inventory API ----
  app.get('/api/servers', requireToken, (_req, res) => {
    const connected = new Set(opts.sshManager.getConnectedServerIds());
    const servers = opts.orchestrator.inventory.listServers().map((s) => ({
      ...s,
      connected: connected.has(s.id),
    }));
    res.json({ servers });
  });

  app.post('/api/servers', requireToken, (req, res) => {
    try {
      const input = req.body as CreateServerInput;
      if (!input.name || !input.host || !input.username || !input.authMethod) {
        res.status(400).json({ error: 'Thiếu trường bắt buộc: name, host, username, authMethod.' });
        return;
      }
      const created = opts.orchestrator.inventory.createServer(input);
      res.status(201).json({ server: created });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.patch('/api/servers/:id', requireToken, (req, res) => {
    try {
      const updated = opts.orchestrator.inventory.updateServer(
        String(req.params.id),
        req.body as Partial<CreateServerInput>,
      );
      if (!updated) {
        res.status(404).json({ error: 'Không tìm thấy máy chủ.' });
        return;
      }
      res.json({ server: updated });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/servers/:id/duplicate', requireToken, (req, res) => {
    const duplicated = opts.orchestrator.inventory.duplicateServer(String(req.params.id));
    if (!duplicated) {
      res.status(404).json({ error: 'Không tìm thấy máy chủ.' });
      return;
    }
    res.status(201).json({ server: duplicated });
  });

  app.patch('/api/folders/rename', requireToken, (req, res) => {
    const { oldName, newName } = req.body as { oldName?: string; newName?: string };
    if (!oldName || newName === undefined) {
      res.status(400).json({ error: 'Thiếu oldName hoặc newName.' });
      return;
    }
    const updatedCount = opts.orchestrator.inventory.renameFolder(oldName, newName);
    res.json({ updatedCount });
  });

  app.patch('/api/servers/:id/security-mode', requireToken, (req, res) => {
    const mode = (req.body as { securityMode?: ServerSecurityMode }).securityMode;
    if (!mode || !['PARANOID', 'STANDARD', 'RELAXED'].includes(mode)) {
      res.status(400).json({ error: 'securityMode phải là PARANOID, STANDARD hoặc RELAXED.' });
      return;
    }
    const updated = opts.orchestrator.inventory.updateSecurityMode(String(req.params.id), mode);
    if (!updated) {
      res.status(404).json({ error: 'Không tìm thấy máy chủ.' });
      return;
    }
    res.json({ server: updated });
  });

  app.post('/api/servers/:id/test', requireToken, async (req, res) => {
    const result = await opts.sshManager.testConnection(String(req.params.id));
    res.json(result);
  });

  app.delete('/api/servers/:id', requireToken, (req, res) => {
    const id = String(req.params.id);
    opts.sshManager.disconnect(id);
    const ok = opts.orchestrator.inventory.deleteServer(id);
    res.json({ deleted: ok });
  });

  // ---- Audit Logs & Live Activity API ----
  app.get('/api/audit', requireToken, (req, res) => {
    const serverId = typeof req.query.serverId === 'string' ? req.query.serverId : undefined;
    const agentId = typeof req.query.agentId === 'string' ? req.query.agentId : undefined;
    const limit = typeof req.query.limit === 'string' ? Number(req.query.limit) : 100;
    const logs = opts.orchestrator.audit.query({ serverId, agentId, limit });
    res.json({ logs });
  });

  // ---- Command Dry-Run Policy Preview (for UI & Testing) ----
  app.post('/api/policy/evaluate', requireToken, (req, res) => {
    const { serverId, command } = req.body as { serverId?: string; command?: string };
    const server = serverId ? opts.orchestrator.inventory.getServer(serverId) : null;
    if (!server || !command) {
      res.status(400).json({ error: 'Cần truyền serverId hợp lệ và command.' });
      return;
    }
    const evaluation = opts.orchestrator.policy.evaluate(command, server);
    res.json({ evaluation });
  });

  // ---- Direct Agent Command Trigger API (also usable by HTTP Agents or UI Simulator) ----
  app.post('/api/agent/execute', requireToken, async (req, res) => {
    try {
      const { agentId, serverId, command, reason, timeoutMs } = req.body as {
        agentId?: string;
        serverId?: string;
        command?: string;
        reason?: string;
        timeoutMs?: number;
      };
      if (!serverId || !command) {
        res.status(400).json({ error: 'Thiếu serverId hoặc command.' });
        return;
      }
      const record = await opts.orchestrator.executeAgentCommand({
        agentId: agentId || 'external-agent',
        serverId,
        command,
        reason: reason || 'Yêu cầu thực thi từ AI Agent',
        timeoutMs,
      });
      res.json({ record });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // ---- Human-in-the-Loop Approval Queue API ----
  app.get('/api/approvals', requireToken, (_req, res) => {
    res.json({ pending: opts.orchestrator.approvals.listPending() });
  });

  app.post('/api/approvals/:id/resolve', requireToken, (req, res) => {
    const resolution = req.body as ApprovalResolution;
    if (!resolution.decision) {
      res.status(400).json({ error: 'Thiếu trường decision.' });
      return;
    }
    const resolved = opts.orchestrator.resolveApproval(String(req.params.id), resolution);
    if (!resolved) {
      res.status(404).json({ error: 'Yêu cầu duyệt không tồn tại hoặc đã được xử lý.' });
      return;
    }
    res.json({ ok: true, request: resolved });
  });

  // ---- Safety, Circuit Breaker & Emergency Kill Switch API ----
  app.get('/api/safety/status', requireToken, (_req, res) => {
    res.json(opts.orchestrator.getSafetyStatus(opts.sshManager.getActiveCommandCount()));
  });

  app.post('/api/safety/emergency-kill', requireToken, (req, res) => {
    const reason = (req.body as { reason?: string }).reason;
    const result = opts.orchestrator.emergencyKillAll(reason);
    res.json({ ok: true, ...result });
  });

  app.post('/api/safety/unfreeze-all', requireToken, (_req, res) => {
    opts.orchestrator.unfreezeAll();
    res.json({ ok: true });
  });

  app.post('/api/safety/unfreeze/:agentId', requireToken, (req, res) => {
    opts.orchestrator.unfreezeAgent(String(req.params.agentId));
    res.json({ ok: true });
  });

  app.post('/api/commands/:id/kill', requireToken, (req, res) => {
    const killed = opts.sshManager.killCommand(String(req.params.id));
    res.json({ killed });
  });

  // ---- Streamable HTTP MCP Endpoint (127.0.0.1 only, protected by X-Iterm-Token) ----
  app.post('/mcp', requireToken, async (req, res) => {
    const mcpServer = createItermMcpServer(opts.orchestrator);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    res.on('close', () => {
      void transport.close();
      void mcpServer.close();
    });
    await mcpServer.connect(transport);
    await transport.handleRequest(req, res, req.body);
  });

  // ---- Serve built Studio UI if available ----
  if (opts.uiDistDir && fs.existsSync(opts.uiDistDir)) {
    app.use(express.static(opts.uiDistDir));
    app.get('/', (_req, res) => {
      res.sendFile(path.join(opts.uiDistDir!, 'index.html'));
    });
  }

  const server = http.createServer(app);

  // ---- WebSocket Server: /ws/events (Live Monitor) and /ws/terminal (Interactive PTY) ----
  const wssEvents = new WebSocketServer({ noServer: true });
  const wssTerminal = new WebSocketServer({ noServer: true });

  const unsubscribe = opts.orchestrator.subscribe((event) => {
    const payload = JSON.stringify(event);
    for (const client of wssEvents.clients) {
      if (client.readyState === WebSocket.OPEN) {
        client.send(payload);
      }
    }
  });

  wssTerminal.on('connection', (ws, req) => {
    const url = new URL(req.url ?? '/', `http://127.0.0.1:${opts.port}`);
    const serverId = url.searchParams.get('serverId');
    const cols = Number(url.searchParams.get('cols') ?? 100);
    const rows = Number(url.searchParams.get('rows') ?? 30);

    if (!serverId) {
      ws.close(1008, 'Missing serverId');
      return;
    }

    let ptyHandle: InteractivePtyHandle | null = null;
    const serverProfile = opts.orchestrator.inventory.getServer(serverId);
    const isAlreadyConnected = opts.sshManager.getConnectedServerIds().includes(serverId);

    const startPty = (runtimePassword?: string) => {
      opts.sshManager
        .openPtyShell(
          serverId,
          cols,
          rows,
          (data) => {
            if (ws.readyState === WebSocket.OPEN) {
              ws.send(JSON.stringify({ type: 'data', data }));
            }
          },
          () => {
            if (ws.readyState === WebSocket.OPEN) {
              ws.send(JSON.stringify({ type: 'exit' }));
              ws.close();
            }
          },
          runtimePassword,
        )
        .then((handle) => {
          ptyHandle = handle;
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'ready', sessionId: handle.sessionId }));
          }
        })
        .catch((err) => {
          const errMsg = err instanceof Error ? err.message : String(err);
          if (ws.readyState === WebSocket.OPEN) {
            if (
              errMsg === 'AUTH_PASSWORD_REQUIRED' ||
              (serverProfile &&
                (serverProfile.authMethod === 'interactive_password' ||
                  (serverProfile.authMethod === 'password' && !serverProfile.hasStoredSecret)) &&
                /All configured authentication methods failed|Authentication/i.test(errMsg))
            ) {
              ws.send(
                JSON.stringify({
                  type: 'auth_required',
                  prompt: `${serverProfile?.username ?? 'user'}@${serverProfile?.host ?? 'server'}'s password: `,
                  error: errMsg === 'AUTH_PASSWORD_REQUIRED' ? undefined : 'Sai mật khẩu, vui lòng nhập lại.',
                }),
              );
              return;
            }
            ws.send(JSON.stringify({ type: 'error', message: errMsg }));
            ws.close();
          }
        });
    };

    if (
      !isAlreadyConnected &&
      serverProfile &&
      (serverProfile.authMethod === 'interactive_password' ||
        (serverProfile.authMethod === 'password' && !serverProfile.hasStoredSecret))
    ) {
      ws.send(
        JSON.stringify({
          type: 'auth_required',
          prompt: `${serverProfile.username}@${serverProfile.host}'s password: `,
        }),
      );
    } else {
      startPty();
    }

    ws.on('message', (raw) => {
      try {
        const msg = JSON.parse(raw.toString('utf8')) as {
          type: 'input' | 'resize' | 'auth_password';
          data?: string;
          password?: string;
          cols?: number;
          rows?: number;
        };
        if (msg.type === 'auth_password' && typeof msg.password === 'string') {
          startPty(msg.password);
        } else if (msg.type === 'input' && typeof msg.data === 'string') {
          ptyHandle?.write(msg.data);
        } else if (msg.type === 'resize' && msg.cols && msg.rows) {
          ptyHandle?.resize(msg.cols, msg.rows);
        }
      } catch {
        // ignore malformed frames
      }
    });

    ws.on('close', () => {
      ptyHandle?.close();
    });
  });

  server.on('upgrade', (req, socket, head) => {
    const origin = req.headers.origin;
    if (origin && !allowedOrigins.has(origin)) {
      socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
      socket.destroy();
      return;
    }

    const url = new URL(req.url ?? '/', `http://127.0.0.1:${opts.port}`);
    const token = url.searchParams.get('token');
    if (token !== opts.sessionToken) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();
      return;
    }

    if (url.pathname === '/ws/events') {
      wssEvents.handleUpgrade(req, socket, head, (ws) => {
        wssEvents.emit('connection', ws, req);
      });
    } else if (url.pathname === '/ws/terminal') {
      wssTerminal.handleUpgrade(req, socket, head, (ws) => {
        wssTerminal.emit('connection', ws, req);
      });
    } else {
      socket.destroy();
    }
  });

  return {
    server,
    start: () =>
      new Promise<void>((resolve) => {
        // Strictly bind to 127.0.0.1 ONLY
        server.listen(opts.port, '127.0.0.1', () => resolve());
      }),
    stop: () =>
      new Promise<void>((resolve) => {
        unsubscribe();
        wssEvents.close();
        wssTerminal.close();
        opts.sshManager.closeAll();
        server.close(() => resolve());
      }),
  };
}
