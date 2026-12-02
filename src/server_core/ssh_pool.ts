import crypto from 'node:crypto';
import fs from 'node:fs';
import { Client, type ClientChannel, type ConnectConfig } from 'ssh2';
import type { CommandExecResult } from '../shared/types.js';
import type { ServerInventoryService } from './inventory.js';

export interface ActiveCommandHandle {
  commandId: string;
  serverId: string;
  kill: () => void;
}

export interface InteractivePtyHandle {
  sessionId: string;
  serverId: string;
  write: (data: string) => void;
  resize: (cols: number, rows: number) => void;
  close: () => void;
}

/**
 * Extensible ServerTransport interface — allows community contributors
 * to add Docker Exec, Kubernetes Pod Exec, AWS SSM, or Tailscale SSH transports.
 */
export interface ServerTransport {
  execCommand(
    commandId: string,
    serverId: string,
    command: string,
    options?: {
      timeoutMs?: number;
      onStdout?: (chunk: string) => void;
      onStderr?: (chunk: string) => void;
    },
  ): Promise<CommandExecResult>;
  killCommand(commandId: string): boolean;
  killAllCommands(): number;
}

/**
 * SSH2 Session Pool, Host Key Verifier (TOFU), isolated exec runner with kill handles,
 * and interactive PTY shell manager for xterm.js.
 */
export class SshSessionManager implements ServerTransport {
  private readonly clients = new Map<string, Client>();
  private readonly activeCommands = new Map<string, ActiveCommandHandle>();
  private readonly activePtys = new Map<string, InteractivePtyHandle>();

  constructor(private readonly inventory: ServerInventoryService) {}

  getConnectedServerIds(): string[] {
    return Array.from(this.clients.keys());
  }

  getActiveCommandCount(): number {
    return this.activeCommands.size;
  }

  async ensureConnected(serverId: string, runtimePassword?: string): Promise<Client> {
    const existing = this.clients.get(serverId);
    if (existing) {
      return existing;
    }

    const creds = this.inventory.getDecryptedCredentials(serverId);
    if (!creds) {
      throw new Error(`Không tìm thấy máy chủ với ID: ${serverId}`);
    }

    const { profile, secret, passphrase } = creds;
    const effectivePassword = runtimePassword ?? secret;

    const config: ConnectConfig = {
      host: profile.host,
      port: profile.port,
      username: profile.username,
      readyTimeout: 15000,
      keepaliveInterval: 15000,
      keepaliveCountMax: 3,
      tryKeyboard: true,
      hostVerifier: (hashedKey: Buffer | string) => {
        const buf = typeof hashedKey === 'string' ? Buffer.from(hashedKey, 'hex') : hashedKey;
        const fp = `SHA256:${crypto.createHash('sha256').update(buf).digest('base64')}`;
        if (!profile.trustedHostFingerprint) {
          // Trust On First Use (TOFU): record host fingerprint automatically on first connection
          this.inventory.setTrustedHostFingerprint(serverId, fp);
          return true;
        }
        return profile.trustedHostFingerprint === fp;
      },
    };

    if (profile.authMethod === 'interactive_password' || profile.authMethod === 'password') {
      if (!effectivePassword) {
        throw new Error('AUTH_PASSWORD_REQUIRED');
      }
      config.password = effectivePassword;
    } else if (profile.authMethod === 'private_key') {
      if (!secret) throw new Error('Thiếu nội dung SSH Private Key cho máy chủ này.');
      config.privateKey = secret;
      if (passphrase) config.passphrase = passphrase;
    } else if (profile.authMethod === 'key_file_path') {
      if (!profile.keyFilePath || !fs.existsSync(profile.keyFilePath)) {
        throw new Error(`Không tìm thấy tệp khóa SSH tại: ${profile.keyFilePath ?? '(trống)'}`);
      }
      config.privateKey = fs.readFileSync(profile.keyFilePath);
      if (passphrase) config.passphrase = passphrase;
    } else if (profile.authMethod === 'ssh_agent') {
      config.agent = process.env.SSH_AUTH_SOCK || 'pageant';
    }

    return await new Promise<Client>((resolve, reject) => {
      const client = new Client();

      client.on('keyboard-interactive', (_name, _instructions, _lang, prompts, finish) => {
        if (effectivePassword) {
          finish(prompts.map(() => effectivePassword));
        } else {
          finish([]);
        }
      });

      client.on('ready', () => {
        this.clients.set(serverId, client);
        resolve(client);
      });

      client.on('error', (err) => {
        this.clients.delete(serverId);
        reject(new Error(`Lỗi kết nối SSH (${profile.host}:${profile.port}): ${err.message}`));
      });

      client.on('close', () => {
        this.clients.delete(serverId);
      });

      client.on('end', () => {
        this.clients.delete(serverId);
      });

      client.connect(config);
    });
  }

  disconnect(serverId: string): void {
    const client = this.clients.get(serverId);
    if (client) {
      client.end();
      this.clients.delete(serverId);
    }
  }

  async testConnection(serverId: string): Promise<{ ok: boolean; latencyMs: number; error?: string }> {
    const start = Date.now();
    try {
      await this.ensureConnected(serverId);
      return { ok: true, latencyMs: Date.now() - start };
    } catch (err) {
      return {
        ok: false,
        latencyMs: Date.now() - start,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async execCommand(
    commandId: string,
    serverId: string,
    command: string,
    options?: {
      timeoutMs?: number;
      onStdout?: (chunk: string) => void;
      onStderr?: (chunk: string) => void;
    },
  ): Promise<CommandExecResult> {
    const profile = this.inventory.getServer(serverId);
    if (!profile) {
      throw new Error(`Không tìm thấy máy chủ: ${serverId}`);
    }

    const client = await this.ensureConnected(serverId);
    const timeoutMs = options?.timeoutMs ?? profile.commandTimeoutMs ?? 30000;
    const startTime = Date.now();

    return await new Promise<CommandExecResult>((resolve, reject) => {
      let stdout = '';
      let stderr = '';
      let timedOut = false;
      let killed = false;
      let settled = false;
      let activeStream: ClientChannel | null = null;

      const finish = (exitCode: number) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.activeCommands.delete(commandId);
        resolve({
          stdout,
          stderr,
          exitCode,
          timedOut,
          killed,
          durationMs: Date.now() - startTime,
        });
      };

      const terminateStream = (isTimeout: boolean) => {
        if (settled) return;
        if (isTimeout) timedOut = true;
        else killed = true;
        try {
          activeStream?.signal('KILL');
          activeStream?.close();
          activeStream?.destroy();
        } catch {
          // ignore stream cleanup errors
        }
        finish(isTimeout ? 124 : 137);
      };

      const timer = setTimeout(() => terminateStream(true), timeoutMs);

      this.activeCommands.set(commandId, {
        commandId,
        serverId,
        kill: () => terminateStream(false),
      });

      client.exec(command, (err, stream) => {
        if (err) {
          clearTimeout(timer);
          this.activeCommands.delete(commandId);
          reject(err);
          return;
        }

        activeStream = stream;

        stream.on('data', (data: Buffer) => {
          const text = data.toString('utf8');
          stdout += text;
          options?.onStdout?.(text);
        });

        stream.stderr.on('data', (data: Buffer) => {
          const text = data.toString('utf8');
          stderr += text;
          options?.onStderr?.(text);
        });

        stream.on('close', (code: number | null) => {
          finish(code ?? 0);
        });

        stream.on('error', (streamErr: Error) => {
          stderr += `\n[SSH Stream Error] ${streamErr.message}`;
          finish(1);
        });
      });
    });
  }

  killCommand(commandId: string): boolean {
    const handle = this.activeCommands.get(commandId);
    if (!handle) return false;
    handle.kill();
    return true;
  }

  killAllCommands(): number {
    let count = 0;
    for (const handle of this.activeCommands.values()) {
      handle.kill();
      count++;
    }
    return count;
  }

  async openPtyShell(
    serverId: string,
    cols: number,
    rows: number,
    onData: (data: string) => void,
    onClose: () => void,
    runtimePassword?: string,
  ): Promise<InteractivePtyHandle> {
    const client = await this.ensureConnected(serverId, runtimePassword);
    const sessionId = `pty_${crypto.randomBytes(6).toString('hex')}`;

    return await new Promise<InteractivePtyHandle>((resolve, reject) => {
      client.shell({ term: 'xterm-256color', cols, rows }, (err, stream) => {
        if (err) {
          reject(err);
          return;
        }

        stream.on('data', (chunk: Buffer) => {
          onData(chunk.toString('utf8'));
        });

        stream.on('close', () => {
          this.activePtys.delete(sessionId);
          onClose();
        });

        const handle: InteractivePtyHandle = {
          sessionId,
          serverId,
          write: (data: string) => stream.write(data),
          resize: (c: number, r: number) => stream.setWindow(r, c, 0, 0),
          close: () => {
            try {
              stream.end();
              stream.destroy();
            } catch {
              // ignore
            }
            this.activePtys.delete(sessionId);
          },
        };

        this.activePtys.set(sessionId, handle);
        resolve(handle);
      });
    });
  }

  closeAll(): void {
    this.killAllCommands();
    for (const pty of this.activePtys.values()) {
      pty.close();
    }
    for (const client of this.clients.values()) {
      client.end();
    }
    this.clients.clear();
  }
}
