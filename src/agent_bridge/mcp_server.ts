import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { CommandOrchestrator } from './command_orchestrator.js';
import { OutputGuard } from './output_guard.js';

/**
 * Builds the Iterm MCP Server exposing safe, zero-trust Linux control tools
 * for any MCP-compatible AI Agent (Antigravity, Claude Desktop, Cursor, custom agents).
 */
export function createItermMcpServer(orchestrator: CommandOrchestrator): McpServer {
  const server = new McpServer({
    name: 'iterm-linux-control',
    version: '0.1.0',
  });

  server.tool(
    'iterm_list_servers',
    'Liệt kê danh sách các máy chủ Linux đã cấu hình trong Iterm (chỉ trả metadata an toàn, không lộ khóa SSH hay mật khẩu).',
    {},
    async () => {
      const servers = orchestrator.inventory.listServers().map((s) => ({
        id: s.id,
        name: s.name,
        host: s.host,
        port: s.port,
        username: s.username,
        environment: s.environment,
        securityMode: s.securityMode,
        tags: s.tags,
      }));
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify({ count: servers.length, servers }, null, 2),
          },
        ],
      };
    },
  );

  server.tool(
    'iterm_execute_command',
    'Gửi lệnh Linux để thực thi trên máy chủ thông qua Iterm Zero-Trust Gate. Lệnh đọc an toàn có thể tự chạy (tùy cấu hình server), lệnh quan trọng/nguy hiểm sẽ tạm dừng chờ người vận hành duyệt trực tiếp trên Iterm Studio.',
    {
      serverId: z.string().describe('ID của máy chủ (lấy từ iterm_list_servers)'),
      command: z.string().min(1).describe('Lệnh Linux cần thực thi'),
      reason: z.string().min(3).describe('Giải thích ngắn gọn, rõ ràng lý do cần chạy lệnh này để người vận hành dễ duyệt'),
      agentId: z.string().default('mcp-agent').describe('Tên định danh của AI Agent đang gọi lệnh'),
      timeoutMs: z.number().int().min(1000).max(300000).optional().describe('Thời gian chờ tối đa (ms)'),
    },
    async ({ serverId, command, reason, agentId, timeoutMs }) => {
      const record = await orchestrator.executeAgentCommand({
        agentId,
        serverId,
        command,
        reason,
        timeoutMs,
      });

      return {
        content: [
          {
            type: 'text',
            text: OutputGuard.wrapUntrustedForMcp({
              commandId: record.id,
              serverName: record.serverName,
              status: record.status,
              exitCode: record.exitCode,
              stdout: record.stdout,
              stderr: record.stderr,
              durationMs: record.durationMs,
            }),
          },
        ],
        isError: ['FAILED', 'REJECTED', 'HARD_BLOCKED', 'CIRCUIT_BLOCKED', 'TIMED_OUT', 'KILLED'].includes(
          record.status,
        ),
      };
    },
  );

  server.tool(
    'iterm_get_command_status',
    'Tra cứu trạng thái và kết quả chi tiết của một lệnh theo commandId.',
    {
      commandId: z.string().describe('Mã định danh lệnh (cmd_...)'),
    },
    async ({ commandId }) => {
      const record = orchestrator.audit.getById(commandId);
      if (!record) {
        return {
          content: [{ type: 'text', text: `Không tìm thấy lệnh với ID: ${commandId}` }],
          isError: true,
        };
      }
      return {
        content: [
          {
            type: 'text',
            text: OutputGuard.wrapUntrustedForMcp({
              commandId: record.id,
              serverName: record.serverName,
              status: record.status,
              exitCode: record.exitCode,
              stdout: record.stdout,
              stderr: record.stderr,
              durationMs: record.durationMs,
            }),
          },
        ],
      };
    },
  );

  server.tool(
    'iterm_read_recent_logs',
    'Đọc danh sách lịch sử các lệnh gần nhất đã chạy trên máy chủ (đã che dữ liệu nhạy cảm).',
    {
      serverId: z.string().optional().describe('Lọc theo ID máy chủ'),
      limit: z.number().int().min(1).max(50).default(10).describe('Số bản ghi tối đa'),
    },
    async ({ serverId, limit }) => {
      const logs = orchestrator.audit.query({ serverId, limit }).map((r) => ({
        id: r.id,
        agentId: r.agentId,
        serverName: r.serverName,
        command: r.executedCommand,
        riskLevel: r.riskLevel,
        status: r.status,
        exitCode: r.exitCode,
        createdAt: r.createdAt,
      }));
      return {
        content: [{ type: 'text', text: JSON.stringify({ logs }, null, 2) }],
      };
    },
  );

  return server;
}
