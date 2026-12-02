import type http from 'node:http';
import fs from 'node:fs';
import Fastify, { type FastifyReply, type FastifyRequest } from 'fastify';
import fastifyStatic from '@fastify/static';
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
 * Local-First Fastify HTTP + WebSocket + MCP Control Server.
 * Security hardening:
 * - Strictly binds to 127.0.0.1 ONLY (never 0.0.0.0)
 * - Validates Origin header in Fastify onRequest hook to prevent DNS Rebinding attacks
 * - Enforces X-Iterm-Token (or ?token= for WebSocket) on all /api/* and /mcp routes
 */
export function createLocalControlServer(opts: LocalControlServerOptions): {
  server: http.Server;
  start: () => Promise<void>;
  stop: () => Promise<void>;
} {
  const fastify = Fastify({
    logger: false,
    bodyLimit: 1024 * 1024, // 1MB
  });

  const allowedOrigins = new Set([
    `http://127.0.0.1:${opts.port}`,
    `http://localhost:${opts.port}`,
    'http://127.0.0.1:5173',
    'http://localhost:5173',
  ]);

  // Strict Origin & CORS guard for localhost & DNS rebinding protection
  fastify.addHook('onRequest', async (request: FastifyRequest, reply: FastifyReply) => {
    const origin = request.headers.origin;
    if (origin) {
      if (!allowedOrigins.has(origin)) {
        return reply.code(403).send({ error: 'Blocked by Iterm Localhost Origin Guard' });
      }
      reply.header('Access-Control-Allow-Origin', origin);
      reply.header('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
      reply.header('Access-Control-Allow-Headers', 'Content-Type, X-Iterm-Token, Mcp-Session-Id');
    }
    if (request.method === 'OPTIONS') {
      return reply.code(204).send();
    }
  });

  // Token authentication preHandler for all /api/* and /mcp routes
  const requireToken = async (request: FastifyRequest, reply: FastifyReply) => {
    const headerToken = request.headers['x-iterm-token'];
    const query = request.query as Record<string, string | undefined>;
    const provided = Array.isArray(headerToken) ? headerToken[0] : (headerToken ?? query?.token);
    if (provided !== opts.sessionToken) {
      return reply.code(401).send({ error: 'Unauthorized: thiếu hoặc sai X-Iterm-Token.' });
    }
  };

  // Public health endpoint (no sensitive info)
  fastify.get('/health', async () => ({
    status: 'ok',
    product: 'Iterm',
    engine: 'fastify',
    mode: 'local-first',
  }));

  // ---- Server Inventory API ----
  fastify.get('/api/servers', { preHandler: requireToken }, async () => {
    const connected = new Set(opts.sshManager.getConnectedServerIds());
    const servers = opts.orchestrator.inventory.listServers().map((s) => ({
      ...s,
      connected: connected.has(s.id),
    }));
    return { servers };
  });

  fastify.post('/api/servers', { preHandler: requireToken }, async (request, reply) => {
    try {
      const input = request.body as CreateServerInput;
      if (!input?.name || !input?.host || !input?.username || !input?.authMethod) {
        return reply.code(400).send({ error: 'Thiếu trường bắt buộc: name, host, username, authMethod.' });
      }
      const created = opts.orchestrator.inventory.createServer(input);
      return reply.code(201).send({ server: created });
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  fastify.patch<{ Params: { id: string } }>(
    '/api/servers/:id',
    { preHandler: requireToken },
    async (request, reply) => {
      try {
        const updated = opts.orchestrator.inventory.updateServer(
          request.params.id,
          request.body as Partial<CreateServerInput>,
        );
        if (!updated) {
          return reply.code(404).send({ error: 'Không tìm thấy máy chủ.' });
        }
        return { server: updated };
      } catch (err) {
        return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
      }
    },
  );

  fastify.post<{ Params: { id: string } }>(
    '/api/servers/:id/duplicate',
    { preHandler: requireToken },
    async (request, reply) => {
      const duplicated = opts.orchestrator.inventory.duplicateServer(request.params.id);
      if (!duplicated) {
        return reply.code(404).send({ error: 'Không tìm thấy máy chủ.' });
      }
      return reply.code(201).send({ server: duplicated });
    },
  );

  fastify.patch('/api/folders/rename', { preHandler: requireToken }, async (request, reply) => {
    const { oldName, newName } = (request.body ?? {}) as { oldName?: string; newName?: string };
    if (!oldName || newName === undefined) {
      return reply.code(400).send({ error: 'Thiếu oldName hoặc newName.' });
    }
    const updatedCount = opts.orchestrator.inventory.renameFolder(oldName, newName);
    return { updatedCount };
  });

  fastify.patch<{ Params: { id: string } }>(
    '/api/servers/:id/security-mode',
    { preHandler: requireToken },
    async (request, reply) => {
      const mode = (request.body as { securityMode?: ServerSecurityMode })?.securityMode;
      if (!mode || !['PARANOID', 'STANDARD', 'RELAXED'].includes(mode)) {
        return reply.code(400).send({ error: 'securityMode phải là PARANOID, STANDARD hoặc RELAXED.' });
      }
      const updated = opts.orchestrator.inventory.updateSecurityMode(request.params.id, mode);
      if (!updated) {
        return reply.code(404).send({ error: 'Không tìm thấy máy chủ.' });
      }
      return { server: updated };
    },
  );

  fastify.post<{ Params: { id: string } }>(
    '/api/servers/:id/test',
    { preHandler: requireToken },
    async (request) => opts.sshManager.testConnection(request.params.id),
  );

  fastify.delete<{ Params: { id: string } }>(
    '/api/servers/:id',
    { preHandler: requireToken },
    async (request) => {
      opts.sshManager.disconnect(request.params.id);
      const deleted = opts.orchestrator.inventory.deleteServer(request.params.id);
      return { deleted };
    },
  );

  // ---- Audit Logs & Live Activity API ----
  fastify.get('/api/audit', { preHandler: requireToken }, async (request) => {
    const q = request.query as { serverId?: string; agentId?: string; limit?: string };
    const limit = q.limit ? Number(q.limit) : 100;
    const logs = opts.orchestrator.audit.query({
      serverId: q.serverId,
      agentId: q.agentId,
      limit,
    });
    return { logs };
  });

  // ---- Command Dry-Run Policy Preview ----
  fastify.post('/api/policy/evaluate', { preHandler: requireToken }, async (request, reply) => {
    const { serverId, command } = (request.body ?? {}) as { serverId?: string; command?: string };
    const server = serverId ? opts.orchestrator.inventory.getServer(serverId) : null;
    if (!server || !command) {
      return reply.code(400).send({ error: 'Cần truyền serverId hợp lệ và command.' });
    }
    const evaluation = opts.orchestrator.policy.evaluate(command, server);
    return { evaluation };
  });

  // ---- Direct Agent Command Trigger API ----
  fastify.post('/api/agent/execute', { preHandler: requireToken }, async (request, reply) => {
    try {
      const { agentId, serverId, command, reason, timeoutMs } = (request.body ?? {}) as {
        agentId?: string;
        serverId?: string;
        command?: string;
        reason?: string;
        timeoutMs?: number;
      };
      if (!serverId || !command) {
        return reply.code(400).send({ error: 'Thiếu serverId hoặc command.' });
      }
      const record = await opts.orchestrator.executeAgentCommand({
        agentId: agentId || 'external-agent',
        serverId,
        command,
        reason: reason || 'Yêu cầu thực thi từ AI Agent',
        timeoutMs,
      });
      return { record };
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // ---- Human-in-the-Loop Approval Queue API ----
  fastify.get('/api/approvals', { preHandler: requireToken }, async () => ({
    pending: opts.orchestrator.approvals.listPending(),
  }));

  fastify.post<{ Params: { id: string } }>(
    '/api/approvals/:id/resolve',
    { preHandler: requireToken },
    async (request, reply) => {
      const resolution = request.body as ApprovalResolution;
      if (!resolution?.decision) {
        return reply.code(400).send({ error: 'Thiếu trường decision.' });
      }
      const resolved = opts.orchestrator.resolveApproval(request.params.id, resolution);
      if (!resolved) {
        return reply.code(404).send({ error: 'Yêu cầu duyệt không tồn tại hoặc đã được xử lý.' });
      }
      return { ok: true, request: resolved };
    },
  );

  // ---- Safety, Circuit Breaker & Emergency Kill Switch API ----
  fastify.get('/api/safety/status', { preHandler: requireToken }, async () =>
    opts.orchestrator.getSafetyStatus(opts.sshManager.getActiveCommandCount()),
  );

  fastify.post('/api/safety/emergency-kill', { preHandler: requireToken }, async (request) => {
    const reason = (request.body as { reason?: string } | undefined)?.reason;
    const result = opts.orchestrator.emergencyKillAll(reason);
    return { ok: true, ...result };
  });

  fastify.post('/api/safety/unfreeze-all', { preHandler: requireToken }, async () => {
    opts.orchestrator.unfreezeAll();
    return { ok: true };
  });

  fastify.post<{ Params: { agentId: string } }>(
    '/api/safety/unfreeze/:agentId',
    { preHandler: requireToken },
    async (request) => {
      opts.orchestrator.unfreezeAgent(request.params.agentId);
      return { ok: true };
    },
  );

  fastify.post<{ Params: { id: string } }>(
    '/api/commands/:id/kill',
    { preHandler: requireToken },
    async (request) => {
      const killed = opts.sshManager.killCommand(request.params.id);
      return { killed };
    },
  );

  // ---- Streamable HTTP MCP Endpoint (127.0.0.1 only, protected by X-Iterm-Token) ----
  fastify.post('/mcp', { preHandler: requireToken }, async (request, reply) => {
    reply.hijack();
    const mcpServer = createItermMcpServer(opts.orchestrator);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    reply.raw.on('close', () => {
      void transport.close();
      void mcpServer.close();
    });
    await mcpServer.connect(transport);
    await transport.handleRequest(request.raw, reply.raw, request.body);
  });

  // ---- Serve built Studio UI if available ----
  if (opts.uiDistDir && fs.existsSync(opts.uiDistDir)) {
    void fastify.register(fastifyStatic, {
      root: opts.uiDistDir,
      prefix: '/',
    });
  }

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

  fastify.server.on('upgrade', (req, socket, head) => {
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
    server: fastify.server,
    start: async () => {
      // Strictly bind to 127.0.0.1 ONLY
      await fastify.listen({ port: opts.port, host: '127.0.0.1' });
    },
    stop: async () => {
      unsubscribe();
      wssEvents.close();
      wssTerminal.close();
      opts.sshManager.closeAll();
      await fastify.close();
    },
  };
}
