import React, { useEffect, useRef, useState } from 'react';
import { Terminal, type ITheme } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { getWsBase, type ServerProfile } from '../api';
import { translations, type Locale } from '../i18n';

const DARK_TERMINAL_THEME: ITheme = {
  background: '#11141b',
  foreground: '#e6edf3',
  cursor: '#3b82f6',
  selectionBackground: 'rgba(59, 130, 246, 0.35)',
  black: '#1f2430',
  red: '#f87171',
  green: '#34d399',
  yellow: '#fbbf24',
  blue: '#60a5fa',
  magenta: '#c084fc',
  cyan: '#22d3ee',
  white: '#e6edf3',
};

const LIGHT_TERMINAL_THEME: ITheme = {
  background: '#fafbfc',
  foreground: '#1f2937',
  cursor: '#2563eb',
  selectionBackground: 'rgba(37, 99, 235, 0.2)',
  black: '#111827',
  red: '#dc2626',
  green: '#059669',
  yellow: '#b45309',
  blue: '#2563eb',
  magenta: '#7c3aed',
  cyan: '#0891b2',
  white: '#4b5563',
};

interface TerminalPaneProps {
  server: ServerProfile | null;
  token: string;
  visible?: boolean;
  theme: 'light' | 'dark';
  locale: Locale;
  fontSize?: number;
}

export const TerminalPane: React.FC<TerminalPaneProps> = ({
  server,
  token,
  visible = true,
  theme,
  locale,
  fontSize = 13.5,
}) => {
  const t = translations[locale];
  const containerRef = useRef<HTMLDivElement | null>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const [status, setStatus] = useState<'idle' | 'connecting' | 'auth' | 'connected' | 'error'>('idle');
  const [errorMsg, setErrorMsg] = useState('');

  // Sync xterm.js theme & fontSize live from Settings
  useEffect(() => {
    if (termRef.current) {
      termRef.current.options.theme = theme === 'dark' ? DARK_TERMINAL_THEME : LIGHT_TERMINAL_THEME;
      termRef.current.options.fontSize = fontSize;
      fitRef.current?.fit();
    }
  }, [theme, fontSize]);

  // Re-fit & focus terminal smoothly when switching back to Terminal tab
  useEffect(() => {
    if (visible && fitRef.current && termRef.current) {
      requestAnimationFrame(() => {
        fitRef.current?.fit();
        termRef.current?.focus();
        if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN && termRef.current) {
          wsRef.current.send(
            JSON.stringify({
              type: 'resize',
              cols: termRef.current.cols,
              rows: termRef.current.rows,
            }),
          );
        }
      });
    }
  }, [visible]);

  useEffect(() => {
    if (!server || !containerRef.current || !token) {
      setStatus('idle');
      return;
    }

    const term = new Terminal({
      cursorBlink: true,
      fontSize: 13.5,
      lineHeight: 1.35,
      fontFamily: "'JetBrains Mono', 'Cascadia Code', 'Fira Code', Consolas, monospace",
      theme: theme === 'dark' ? DARK_TERMINAL_THEME : LIGHT_TERMINAL_THEME,
    });
    const fitAddon = new FitAddon();
    term.loadAddon(fitAddon);
    term.open(containerRef.current);
    fitAddon.fit();
    term.focus();

    termRef.current = term;
    fitRef.current = fitAddon;

    let awaitingPassword = false;
    let passwordBuffer = '';

    setStatus('connecting');
    setErrorMsg('');
    term.writeln(`[Iterm] SSH -> ${server.username}@${server.host}:${server.port}...`);

    const wsUrl = `${getWsBase()}/ws/terminal?token=${encodeURIComponent(token)}&serverId=${encodeURIComponent(server.id)}&cols=${term.cols}&rows=${term.rows}`;
    const ws = new WebSocket(wsUrl);
    wsRef.current = ws;

    ws.onmessage = (evt) => {
      try {
        const msg = JSON.parse(evt.data) as {
          type: string;
          data?: string;
          message?: string;
          prompt?: string;
          error?: string;
        };
        if (msg.type === 'auth_required') {
          awaitingPassword = true;
          passwordBuffer = '';
          setStatus('auth');
          if (msg.error) {
            term.writeln(`\r\n\x1b[31m${msg.error}\x1b[0m`);
          }
          term.write(msg.prompt || `${server.username}@${server.host}'s password: `);
          term.focus();
        } else if (msg.type === 'ready') {
          awaitingPassword = false;
          passwordBuffer = '';
          setStatus('connected');
          term.writeln('\x1b[32m[Iterm] Connected.\x1b[0m\r\n');
          term.focus();
        } else if (msg.type === 'data' && msg.data) {
          term.write(msg.data);
        } else if (msg.type === 'error') {
          awaitingPassword = false;
          setStatus('error');
          setErrorMsg(msg.message || 'SSH Error');
          term.writeln(`\r\n\x1b[31m[Error]\x1b[0m ${msg.message || 'SSH connection failed'}`);
        } else if (msg.type === 'exit') {
          awaitingPassword = false;
          term.writeln('\r\n\x1b[33m[Iterm] Session closed.\x1b[0m');
        }
      } catch {
        // ignore
      }
    };

    ws.onerror = () => {
      setStatus('error');
      setErrorMsg('WebSocket Error');
    };

    const dataDispose = term.onData((data) => {
      if (awaitingPassword) {
        if (data === '\r' || data === '\n') {
          term.write('\r\n');
          awaitingPassword = false;
          setStatus('connecting');
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'auth_password', password: passwordBuffer }));
          }
          passwordBuffer = '';
        } else if (data === '\u007f' || data === '\b') {
          if (passwordBuffer.length > 0) {
            passwordBuffer = passwordBuffer.slice(0, -1);
          }
        } else if (data === '\u0003') {
          passwordBuffer = '';
          term.write('^C\r\n');
        } else if (data >= ' ') {
          passwordBuffer += data;
        }
        return;
      }

      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'input', data }));
      }
    });

    const onResize = () => {
      fitAddon.fit();
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'resize', cols: term.cols, rows: term.rows }));
      }
    };
    window.addEventListener('resize', onResize);

    const resizeObserver = new ResizeObserver(() => {
      requestAnimationFrame(() => {
        if (!containerRef.current || containerRef.current.clientWidth === 0) return;
        fitAddon.fit();
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'resize', cols: term.cols, rows: term.rows }));
        }
      });
    });
    resizeObserver.observe(containerRef.current);

    return () => {
      resizeObserver.disconnect();
      window.removeEventListener('resize', onResize);
      dataDispose.dispose();
      ws.close();
      term.dispose();
      wsRef.current = null;
      termRef.current = null;
      fitRef.current = null;
    };
  }, [server?.id, token]);

  if (!server) {
    return (
      <div
        style={{
          flex: 1,
          display: 'grid',
          placeItems: 'center',
          color: 'var(--text-muted)',
          padding: 32,
          textAlign: 'center',
        }}
      >
        {t.selectServerHint}
      </div>
    );
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', minWidth: 0, overflow: 'hidden' }}>
      <div className="pane-header" style={{ gap: 8, minWidth: 0 }}>
        <span
          className="mono"
          style={{
            color: 'var(--text-primary)',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
            minWidth: 0,
          }}
        >
          {server.username}@{server.host}:{server.port}
        </span>
        <span
          className={`badge badge-${
            status === 'connected'
              ? 'COMPLETED'
              : status === 'auth'
                ? 'PENDING_APPROVAL'
                : status === 'error'
                  ? 'CRITICAL'
                  : 'MEDIUM'
          }`}
          style={{ flexShrink: 0, maxWidth: '60%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
        >
          {status === 'connected'
            ? t.termOnline
            : status === 'auth'
              ? t.termAuth
              : status === 'error'
                ? errorMsg
                : t.termConnecting}
        </span>
      </div>
      <div
        ref={containerRef}
        onClick={() => termRef.current?.focus()}
        style={{
          flex: 1,
          minHeight: 0,
          background: 'var(--bg-terminal)',
          padding: '10px 12px',
        }}
      />
    </div>
  );
};
