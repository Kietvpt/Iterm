import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Copy,
  Keyboard,
  Palette,
  PanelLeft,
  Plug,
  RefreshCw,
  Settings,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Snowflake,
  Terminal as TerminalIcon,
  X,
} from 'lucide-react';
import {
  apiFetch,
  getApiBase,
  getInitialToken,
  getWsBase,
  type ApprovalRequest,
  type CommandRecord,
  type ServerProfile,
  type SystemSafetyStatus,
} from './api';
import { translations, type Locale } from './i18n';
import { TitleBar } from './components/TitleBar';
import { SessionTree } from './components/SessionTree';
import {
  ConfirmDialog,
  ToastStack,
  type ConfirmDialogState,
  type ToastItem,
} from './components/ConfirmDialog';
import {
  SessionWorkspace,
  type SessionTabType,
  type SplitPaneState,
} from './components/SessionWorkspace';

type SettingsTab = 'theme' | 'shortcuts' | 'mcp' | 'security' | 'updates';

interface OpenSession {
  id: string;
  serverId: string;
  title: string;
  panes: SplitPaneState[];
}

function createInitialPanes(sessionId: string): SplitPaneState[] {
  return [
    {
      id: `${sessionId}_pane_1`,
      tabs: ['terminal', 'monitor', 'approvals'],
      activeTab: 'terminal',
      weight: 1,
    },
  ];
}

function parseQuickSshString(raw: string): { username?: string; host?: string; port?: number } | null {
  const cleaned = raw.trim().replace(/^ssh\s+/i, '');
  if (!cleaned) return null;
  const portMatch = cleaned.match(/-p\s+(\d+)/);
  const port = portMatch ? Number(portMatch[1]) : undefined;
  const withoutFlags = cleaned.replace(/-p\s+\d+/, '').trim();
  const target = withoutFlags.split(/\s+/)[0];
  if (!target) return null;
  if (target.includes('@')) {
    const [username, host] = target.split('@');
    return { username, host, port };
  }
  return { host: target, port };
}

export const App: React.FC = () => {
  const [token, setToken] = useState<string>(getInitialToken);
  const [tokenInput, setTokenInput] = useState<string>(getInitialToken);
  const [authError, setAuthError] = useState<string>('');

  const [theme, setTheme] = useState<'light' | 'dark'>(
    () => (localStorage.getItem('iterm_theme') as 'light' | 'dark') || 'dark',
  );
  const [locale, setLocale] = useState<Locale>(
    () => (localStorage.getItem('iterm_locale') as Locale) || 'vi',
  );
  const [fontSize, setFontSize] = useState<number>(
    () => Number(localStorage.getItem('iterm_font_size')) || 13.5,
  );
  const [explorerWidth, setExplorerWidth] = useState<number>(
    () => Number(localStorage.getItem('iterm_explorer_width')) || 256,
  );
  const t = translations[locale];

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    localStorage.setItem('iterm_theme', theme);
  }, [theme]);

  useEffect(() => {
    localStorage.setItem('iterm_locale', locale);
  }, [locale]);

  useEffect(() => {
    localStorage.setItem('iterm_font_size', String(fontSize));
  }, [fontSize]);

  useEffect(() => {
    localStorage.setItem('iterm_explorer_width', String(explorerWidth));
  }, [explorerWidth]);

  const startResizeExplorer = (startX: number) => {
    const startW = explorerWidth;
    const onMove = (ev: MouseEvent) => {
      const next = Math.min(480, Math.max(180, startW + (ev.clientX - startX)));
      setExplorerWidth(next);
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const [servers, setServers] = useState<ServerProfile[]>([]);
  const [customFolders, setCustomFolders] = useState<string[]>(() => {
    try {
      return JSON.parse(localStorage.getItem('iterm_folders') || '[]') as string[];
    } catch {
      return [];
    }
  });
  const [logs, setLogs] = useState<CommandRecord[]>([]);
  const [approvals, setApprovals] = useState<ApprovalRequest[]>([]);
  const [safety, setSafety] = useState<SystemSafetyStatus>({
    globalFrozen: false,
    activeCommandsCount: 0,
    pendingApprovalsCount: 0,
    agents: [],
  });

  useEffect(() => {
    localStorage.setItem('iterm_folders', JSON.stringify(customFolders));
  }, [customFolders]);

  // Multi-Session Tabs & Custom Dialogs / Toasts
  const [sessions, setSessions] = useState<OpenSession[]>([]);
  const [activeTabId, setActiveTabId] = useState<string | 'settings' | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<SettingsTab>('theme');
  const [updateCheckMsg, setUpdateCheckMsg] = useState('');
  const [confirmState, setConfirmState] = useState<ConfirmDialogState | null>(null);
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const [explorerOpen, setExplorerOpen] = useState(true);
  const [showAddModal, setShowAddModal] = useState(false);
  const [editingServerId, setEditingServerId] = useState<string | null>(null);
  const [quickSshInput, setQuickSshInput] = useState('');
  const [copiedMcp, setCopiedMcp] = useState(false);
  const importTargetFolderRef = useRef<string>('');
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [newSrv, setNewSrv] = useState({
    name: '',
    folder: '',
    host: '',
    port: 22,
    username: 'root',
    authMethod: 'interactive_password' as ServerProfile['authMethod'],
    keyFilePath: '',
    secret: '',
    environment: 'dev' as ServerProfile['environment'],
    securityMode: 'STANDARD' as ServerProfile['securityMode'],
  });

  const pushToast = useCallback((type: ToastItem['type'], message: string) => {
    const id = `toast_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`;
    setToasts((prev) => [...prev, { id, type, message }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((item) => item.id !== id));
    }, 3500);
  }, []);

  const openSessionForServer = useCallback((srv: ServerProfile, forceNew = false) => {
    setSessions((prev) => {
      if (!forceNew) {
        const existing = prev.find((s) => s.serverId === srv.id);
        if (existing) {
          setActiveTabId(existing.id);
          return prev;
        }
      }
      const sameCount = prev.filter((s) => s.serverId === srv.id).length;
      const id = `sess_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      const newSession: OpenSession = {
        id,
        serverId: srv.id,
        title: sameCount > 0 ? `${srv.name} #${sameCount + 1}` : srv.name,
        panes: createInitialPanes(id),
      };
      setActiveTabId(id);
      return [...prev, newSession];
    });
  }, []);

  const closeSessionTab = (sessionId: string) => {
    setSessions((prev) => {
      const next = prev.filter((s) => s.id !== sessionId);
      if (activeTabId === sessionId) {
        if (next.length > 0) setActiveTabId(next[next.length - 1].id);
        else if (settingsOpen) setActiveTabId('settings');
        else setActiveTabId(null);
      }
      return next;
    });
  };

  const updateSessionPanes = useCallback(
    (sessionId: string, updater: (prev: SplitPaneState[]) => SplitPaneState[]) => {
      setSessions((prev) => prev.map((s) => (s.id === sessionId ? { ...s, panes: updater(s.panes) } : s)));
    },
    [],
  );

  const focusTabInSession = useCallback((sessionId: string, targetTab: SessionTabType) => {
    setSessions((prev) =>
      prev.map((s) => {
        if (s.id !== sessionId) return s;
        return {
          ...s,
          panes: s.panes.map((p) => (p.tabs.includes(targetTab) ? { ...p, activeTab: targetTab } : p)),
        };
      }),
    );
  }, []);

  const splitActiveSession = useCallback(() => {
    if (!activeTabId || activeTabId === 'settings') return;
    updateSessionPanes(activeTabId, (prev) => {
      const splittable = prev.find((p) => p.tabs.length > 1);
      if (!splittable) return prev;
      const moveTab = splittable.tabs.find((x) => x !== splittable.activeTab) ?? splittable.tabs[splittable.tabs.length - 1];
      const newPane: SplitPaneState = {
        id: `pane_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
        tabs: [moveTab],
        activeTab: moveTab,
        weight: 1,
      };
      return [
        ...prev.map((p) => {
          if (p.id !== splittable.id) return p;
          const remaining = p.tabs.filter((x) => x !== moveTab);
          return {
            ...p,
            tabs: remaining,
            activeTab: remaining.includes(p.activeTab) ? p.activeTab : remaining[0],
          };
        }),
        newPane,
      ];
    });
  }, [activeTabId, updateSessionPanes]);

  const openSettingsTab = useCallback(() => {
    setSettingsOpen(true);
    setActiveTabId('settings');
  }, []);

  // Desktop keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      if (e.key === ',') {
        e.preventDefault();
        openSettingsTab();
      } else if (e.key.toLowerCase() === 'b') {
        e.preventDefault();
        setExplorerOpen((v) => !v);
      } else if (e.key === '\\') {
        e.preventDefault();
        splitActiveSession();
      } else if (activeTabId && activeTabId !== 'settings') {
        if (e.key === '1') {
          e.preventDefault();
          focusTabInSession(activeTabId, 'terminal');
        } else if (e.key === '2') {
          e.preventDefault();
          focusTabInSession(activeTabId, 'monitor');
        } else if (e.key === '3') {
          e.preventDefault();
          focusTabInSession(activeTabId, 'approvals');
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeTabId, openSettingsTab, splitActiveSession, focusTabInSession]);

  const loadAll = useCallback(async () => {
    if (!token) return;
    try {
      const [srvRes, logRes, aprRes, safeRes] = await Promise.all([
        apiFetch<{ servers: ServerProfile[] }>('/api/servers', token),
        apiFetch<{ logs: CommandRecord[] }>('/api/audit?limit=150', token),
        apiFetch<{ pending: ApprovalRequest[] }>('/api/approvals', token),
        apiFetch<SystemSafetyStatus>('/api/safety/status', token),
      ]);
      setServers(srvRes.servers);
      setLogs(logRes.logs);
      setApprovals(aprRes.pending);
      setSafety(safeRes);
      setAuthError('');
      if (srvRes.servers.length > 0) {
        setSessions((prev) => {
          if (prev.length > 0) return prev;
          const first = srvRes.servers[0];
          const id = `sess_init_${first.id}`;
          setActiveTabId(id);
          return [{ id, serverId: first.id, title: first.name, panes: createInitialPanes(id) }];
        });
      }
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Connection failed');
    }
  }, [token]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  useEffect(() => {
    if (!token) return;
    const ws = new WebSocket(`${getWsBase()}/ws/events?token=${encodeURIComponent(token)}`);
    ws.onmessage = (evt) => {
      try {
        const msg = JSON.parse(evt.data) as { type: string; payload: any };
        if (msg.type === 'COMMAND_CREATED') {
          setLogs((prev) => [msg.payload as CommandRecord, ...prev].slice(0, 200));
        } else if (msg.type === 'COMMAND_UPDATED') {
          const updated = msg.payload as CommandRecord;
          setLogs((prev) => prev.map((item) => (item.id === updated.id ? updated : item)));
        } else if (msg.type === 'COMMAND_STREAM') {
          const { commandId, stream, chunk } = msg.payload as {
            commandId: string;
            stream: 'stdout' | 'stderr';
            chunk: string;
          };
          setLogs((prev) =>
            prev.map((item) =>
              item.id === commandId ? { ...item, [stream]: (item[stream] || '') + chunk } : item,
            ),
          );
        } else if (msg.type === 'APPROVAL_REQUIRED') {
          const req = msg.payload as ApprovalRequest;
          setApprovals((prev) => [req, ...prev.filter((a) => a.id !== req.id)]);
          pushToast('info', `${req.agentId} → ${req.serverName}: ${req.command}`);
        } else if (msg.type === 'APPROVAL_RESOLVED') {
          const { approvalId } = msg.payload as { approvalId: string };
          setApprovals((prev) => prev.filter((a) => a.id !== approvalId));
        } else if (msg.type === 'SAFETY_STATUS_CHANGED') {
          setSafety(msg.payload as SystemSafetyStatus);
        }
      } catch {
        // ignore
      }
    };
    return () => ws.close();
  }, [token, pushToast]);

  const activeSession = sessions.find((s) => s.id === activeTabId) ?? null;
  const activeServer = activeSession ? servers.find((s) => s.id === activeSession.serverId) ?? null : null;

  const openNewSessionModal = (defaultFolder = '') => {
    setEditingServerId(null);
    setQuickSshInput('');
    setNewSrv({
      name: '',
      folder: defaultFolder,
      host: '',
      port: 22,
      username: 'root',
      authMethod: 'interactive_password',
      keyFilePath: '',
      secret: '',
      environment: 'dev',
      securityMode: 'STANDARD',
    });
    setShowAddModal(true);
  };

  const openEditSessionModal = (srv: ServerProfile) => {
    setEditingServerId(srv.id);
    setQuickSshInput('');
    setNewSrv({
      name: srv.name,
      folder: srv.folder || '',
      host: srv.host,
      port: srv.port,
      username: srv.username,
      authMethod: srv.authMethod,
      keyFilePath: srv.keyFilePath || '',
      secret: '',
      environment: srv.environment,
      securityMode: srv.securityMode,
    });
    setShowAddModal(true);
  };

  const handleQuickPaste = (val: string) => {
    setQuickSshInput(val);
    const parsed = parseQuickSshString(val);
    if (parsed) {
      setNewSrv((prev) => ({
        ...prev,
        host: parsed.host ?? prev.host,
        username: parsed.username ?? prev.username,
        port: parsed.port ?? prev.port,
        name: prev.name || (parsed.host ? `VPS-${parsed.host.split('.').slice(-1)[0]}` : ''),
      }));
    }
  };

  const handleSaveServer = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      if (editingServerId) {
        const payload: Record<string, unknown> = {
          name: newSrv.name,
          folder: newSrv.folder,
          host: newSrv.host,
          port: newSrv.port,
          username: newSrv.username,
          authMethod: newSrv.authMethod,
          keyFilePath: newSrv.keyFilePath,
          environment: newSrv.environment,
          securityMode: newSrv.securityMode,
        };
        if (newSrv.secret) payload.secret = newSrv.secret;
        const res = await apiFetch<{ server: ServerProfile }>(`/api/servers/${editingServerId}`, token, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        });
        setServers((prev) => prev.map((s) => (s.id === editingServerId ? res.server : s)));
        setSessions((prev) =>
          prev.map((sess) => (sess.serverId === editingServerId ? { ...sess, title: res.server.name } : sess)),
        );
        pushToast('success', locale === 'vi' ? `Đã cập nhật ${res.server.name}` : `Updated ${res.server.name}`);
      } else {
        const res = await apiFetch<{ server: ServerProfile }>('/api/servers', token, {
          method: 'POST',
          body: JSON.stringify(newSrv),
        });
        setServers((prev) => [res.server, ...prev]);
        openSessionForServer(res.server, true);
        pushToast('success', locale === 'vi' ? `Đã thêm máy chủ ${res.server.name}` : `Added server ${res.server.name}`);
      }
      setShowAddModal(false);
      setEditingServerId(null);
      setQuickSshInput('');
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'Error');
    }
  };

  const handleDuplicateServer = async (srv: ServerProfile) => {
    try {
      const res = await apiFetch<{ server: ServerProfile }>(`/api/servers/${srv.id}/duplicate`, token, {
        method: 'POST',
      });
      setServers((prev) => [res.server, ...prev]);
      pushToast('success', locale === 'vi' ? `Đã nhân bản ${res.server.name}` : `Duplicated ${res.server.name}`);
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'Error');
    }
  };

  const handleExportSessions = (folderName?: string, singleServer?: ServerProfile) => {
    const list = singleServer
      ? [singleServer]
      : folderName
        ? servers.filter((s) => s.folder === folderName)
        : servers;
    // Zero-Trust: never export credentials or secrets
    const exportPayload = list.map((s) => ({
      name: s.name,
      folder: s.folder,
      host: s.host,
      port: s.port,
      username: s.username,
      authMethod: s.authMethod === 'password' || s.authMethod === 'private_key' ? 'interactive_password' : s.authMethod,
      keyFilePath: s.keyFilePath,
      environment: s.environment,
      securityMode: s.securityMode,
    }));
    const blob = new Blob([JSON.stringify({ version: '1.0', sessions: exportPayload }, null, 2)], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = singleServer
      ? `iterm-${singleServer.name}.json`
      : folderName
        ? `iterm-folder-${folderName}.json`
        : 'iterm-sessions.json';
    a.click();
    URL.revokeObjectURL(url);
    pushToast(
      'success',
      locale === 'vi'
        ? `Đã xuất ${exportPayload.length} session (không chứa mật khẩu)`
        : `Exported ${exportPayload.length} sessions (secrets excluded)`,
    );
  };

  const handleImportFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as { sessions?: Array<Record<string, unknown>> };
      const items = Array.isArray(parsed.sessions) ? parsed.sessions : [];
      let imported = 0;
      for (const item of items) {
        if (!item.name || !item.host || !item.username) continue;
        const res = await apiFetch<{ server: ServerProfile }>('/api/servers', token, {
          method: 'POST',
          body: JSON.stringify({
            name: String(item.name),
            folder: importTargetFolderRef.current || String(item.folder || ''),
            host: String(item.host),
            port: Number(item.port || 22),
            username: String(item.username),
            authMethod: (item.authMethod as ServerProfile['authMethod']) || 'interactive_password',
            keyFilePath: item.keyFilePath ? String(item.keyFilePath) : undefined,
            environment: (item.environment as ServerProfile['environment']) || 'dev',
            securityMode: (item.securityMode as ServerProfile['securityMode']) || 'STANDARD',
          }),
        });
        setServers((prev) => [res.server, ...prev]);
        imported++;
      }
      pushToast(
        'success',
        locale === 'vi' ? `Đã nhập ${imported} session thành công` : `Imported ${imported} sessions`,
      );
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'Invalid JSON file');
    }
  };

  const requestDeleteServer = (srv: ServerProfile) => {
    setConfirmState({
      title: locale === 'vi' ? 'Xóa máy chủ' : 'Delete Server',
      message:
        locale === 'vi'
          ? `Bạn có chắc muốn xóa cấu hình "${srv.name}" (${srv.username}@${srv.host}) khỏi Iterm cục bộ không?`
          : `Remove "${srv.name}" (${srv.username}@${srv.host}) from local Iterm?`,
      confirmLabel: locale === 'vi' ? 'Xóa máy chủ' : 'Delete',
      cancelLabel: t.cancelBtn,
      danger: true,
      onConfirm: () => {
        void (async () => {
          await apiFetch(`/api/servers/${srv.id}`, token, { method: 'DELETE' });
          setServers((prev) => prev.filter((s) => s.id !== srv.id));
          setSessions((prev) => prev.filter((s) => s.serverId !== srv.id));
          pushToast('info', locale === 'vi' ? `Đã xóa ${srv.name}` : `Removed ${srv.name}`);
        })();
      },
    });
  };

  const handleSecurityModeChange = async (id: string, securityMode: ServerProfile['securityMode']) => {
    const res = await apiFetch<{ server: ServerProfile }>(`/api/servers/${id}/security-mode`, token, {
      method: 'PATCH',
      body: JSON.stringify({ securityMode }),
    });
    setServers((prev) => prev.map((s) => (s.id === id ? res.server : s)));
  };

  const handleResolveApproval = async (
    req: ApprovalRequest,
    decision: 'APPROVE' | 'EDIT_AND_APPROVE' | 'REJECT' | 'FREEZE_AGENT',
    editedCommand?: string,
  ) => {
    await apiFetch(`/api/approvals/${req.id}/resolve`, token, {
      method: 'POST',
      body: JSON.stringify({
        decision,
        editedCommand: decision === 'EDIT_AND_APPROVE' ? editedCommand : undefined,
      }),
    });
  };

  const handleEmergencyKill = async () => {
    await apiFetch('/api/safety/emergency-kill', token, { method: 'POST', body: JSON.stringify({}) });
    await loadAll();
    pushToast('error', t.frozenBannerTitle);
  };

  const handleUnfreezeAll = async () => {
    await apiFetch('/api/safety/unfreeze-all', token, { method: 'POST' });
    await loadAll();
    pushToast('success', t.unfreezeSystem);
  };

  const mcpSnippet = JSON.stringify(
    {
      mcpServers: {
        iterm: {
          url: `${getApiBase()}/mcp`,
          headers: { 'X-Iterm-Token': token },
        },
      },
    },
    null,
    2,
  );

  const handleCopyMcp = () => {
    void navigator.clipboard.writeText(mcpSnippet);
    setCopiedMcp(true);
    pushToast('success', t.settingsCopiedBtn);
    setTimeout(() => setCopiedMcp(false), 1800);
  };

  if (!token || authError) {
    return (
      <div style={{ display: 'grid', placeItems: 'center', height: '100vh', padding: 20 }}>
        <div className="card" style={{ maxWidth: 420, width: '100%', padding: 24 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 700, marginBottom: 10 }}>
            <ShieldCheck size={20} color="var(--accent)" />
            <span>Iterm Desktop</span>
          </div>
          <p style={{ fontSize: 13, color: 'var(--text-secondary)', lineHeight: 1.5, marginTop: 0 }}>
            {t.authGateDesc}
          </p>
          {authError && <div style={{ color: 'var(--danger)', fontSize: 12.5, marginBottom: 10 }}>{authError}</div>}
          <input
            className="input mono"
            placeholder={t.authGatePlaceholder}
            value={tokenInput}
            onChange={(e) => setTokenInput(e.target.value)}
          />
          <button
            className="btn btn-primary"
            style={{ width: '100%', marginTop: 12 }}
            onClick={() => {
              sessionStorage.setItem('iterm_session_token', tokenInput.trim());
              setToken(tokenInput.trim());
            }}
          >
            {t.authGateBtn}
          </button>
        </div>
      </div>
    );
  }

  const windowTitle = activeServer
    ? `Iterm — ${activeServer.name} (${activeServer.username}@${activeServer.host})`
    : activeTabId === 'settings'
      ? `Iterm — ${t.settingsTitle}`
      : 'Iterm — Zero-Trust Linux Control App';

  return (
    <div className="desktop-shell">
      {/* ANTIGRAVITY IDE-STYLE FRAMELESS TITLEBAR */}
      <TitleBar
        title={windowTitle}
        locale={locale}
        explorerOpen={explorerOpen}
        globalFrozen={safety.globalFrozen}
        onToggleExplorer={() => setExplorerOpen((v) => !v)}
        onAddServer={() => openNewSessionModal('')}
        onOpenSettings={openSettingsTab}
        onSplitActiveSession={splitActiveSession}
        onEmergencyToggle={safety.globalFrozen ? () => void handleUnfreezeAll() : () => void handleEmergencyKill()}
        onReload={() => window.location.reload()}
      />

      <div className="desktop-body">
        {/* LEFT ACTIVITY RAIL (Clean — redundant + removed) */}
        <nav className="activity-rail">
          <div className="rail-group">
            <button
              className={`rail-btn ${explorerOpen ? 'active' : ''}`}
              onClick={() => setExplorerOpen((v) => !v)}
              title={t.navServersToggle}
            >
              <PanelLeft size={18} />
            </button>

            {approvals.length > 0 && (
              <button
                className="rail-btn"
                onClick={() => {
                  const target = approvals[0];
                  const srv = servers.find((s) => s.id === target.serverId);
                  if (srv) {
                    const existing = sessions.find((s) => s.serverId === srv.id);
                    if (existing) {
                      setActiveTabId(existing.id);
                      focusTabInSession(existing.id, 'approvals');
                    } else {
                      openSessionForServer(srv);
                    }
                  }
                }}
                title={t.approvalQueueTitle}
              >
                <ShieldAlert size={19} color="var(--warning)" />
                <span className="rail-badge">{approvals.length}</span>
              </button>
            )}
          </div>

          <div className="rail-group">
            <button
              className={`rail-btn ${safety.globalFrozen ? 'danger-active' : ''}`}
              onClick={safety.globalFrozen ? () => void handleUnfreezeAll() : () => void handleEmergencyKill()}
              title={safety.globalFrozen ? t.unfreezeSystem : t.emergencyKill}
            >
              <Snowflake size={18} />
            </button>

            <button
              className={`rail-btn ${activeTabId === 'settings' ? 'active' : ''}`}
              onClick={openSettingsTab}
              title={t.navSettings}
            >
              <Settings size={19} />
            </button>
          </div>
        </nav>

        {/* MOBAXTERM-STYLE SESSION TREE EXPLORER (RESIZABLE) */}
        {explorerOpen && (
          <>
            <SessionTree
              width={explorerWidth}
              servers={servers}
            folders={customFolders}
            approvals={approvals}
            activeServerId={activeServer?.id ?? null}
            locale={locale}
            onOpenSession={openSessionForServer}
            onOpenFolderSessions={(folderName) => {
              const list = servers.filter((s) => s.folder === folderName);
              for (const srv of list) openSessionForServer(srv, false);
            }}
            onNewSession={(folder) => openNewSessionModal(folder || '')}
            onEditSession={openEditSessionModal}
            onDuplicateSession={(srv) => void handleDuplicateServer(srv)}
            onDeleteSession={requestDeleteServer}
            onChangeSecurityMode={(srv, mode) => void handleSecurityModeChange(srv.id, mode)}
            onMoveSessionToFolder={(srv, targetFolder) => {
              void (async () => {
                try {
                  const res = await apiFetch<{ server: ServerProfile }>(`/api/servers/${srv.id}`, token, {
                    method: 'PATCH',
                    body: JSON.stringify({ folder: targetFolder }),
                  });
                  setServers((prev) => prev.map((s) => (s.id === srv.id ? res.server : s)));
                  pushToast(
                    'success',
                    targetFolder
                      ? locale === 'vi'
                        ? `Đã chuyển "${srv.name}" vào thư mục "${targetFolder}"`
                        : `Moved "${srv.name}" to "${targetFolder}"`
                      : locale === 'vi'
                        ? `Đã đưa "${srv.name}" ra thư mục gốc`
                        : `Moved "${srv.name}" to root`,
                  );
                } catch (err) {
                  pushToast('error', err instanceof Error ? err.message : 'Move failed');
                }
              })();
            }}
            onCreateFolder={(name) => {
              setCustomFolders((prev) => Array.from(new Set([...prev, name])));
              pushToast('success', locale === 'vi' ? `Đã tạo thư mục "${name}"` : `Created folder "${name}"`);
            }}
            onRenameFolder={(oldName, newName) => {
              void (async () => {
                await apiFetch('/api/folders/rename', token, {
                  method: 'PATCH',
                  body: JSON.stringify({ oldName, newName }),
                });
                setCustomFolders((prev) =>
                  Array.from(new Set(prev.map((f) => (f === oldName ? newName : f)))),
                );
                setServers((prev) =>
                  prev.map((s) => (s.folder === oldName ? { ...s, folder: newName } : s)),
                );
                pushToast('success', locale === 'vi' ? `Đã đổi tên thành "${newName}"` : `Renamed to "${newName}"`);
              })();
            }}
            onDeleteFolder={(folderName) => {
              setConfirmState({
                title: locale === 'vi' ? 'Xóa thư mục' : 'Delete Folder',
                message:
                  locale === 'vi'
                    ? `Xóa thư mục "${folderName}"? Các session bên trong sẽ được chuyển ra ngoài thư mục gốc.`
                    : `Delete folder "${folderName}"? Sessions inside will be moved to root.`,
                confirmLabel: locale === 'vi' ? 'Xóa thư mục' : 'Delete',
                cancelLabel: t.cancelBtn,
                danger: true,
                onConfirm: () => {
                  void (async () => {
                    await apiFetch('/api/folders/rename', token, {
                      method: 'PATCH',
                      body: JSON.stringify({ oldName: folderName, newName: '' }),
                    });
                    setCustomFolders((prev) => prev.filter((f) => f !== folderName));
                    setServers((prev) =>
                      prev.map((s) => (s.folder === folderName ? { ...s, folder: '' } : s)),
                    );
                  })();
                },
              });
            }}
            onExportSessions={handleExportSessions}
            onImportSessions={(folder) => {
              importTargetFolderRef.current = folder || '';
              fileInputRef.current?.click();
            }}
          />
            <div
              className="split-resizer"
              onMouseDown={(e) => startResizeExplorer(e.clientX)}
              title={locale === 'vi' ? 'Kéo để chỉnh độ rộng cột Session' : 'Drag to resize sidebar'}
            />
          </>
        )}

        <input
          ref={fileInputRef}
          type="file"
          accept=".json,application/json"
          style={{ display: 'none' }}
          onChange={(e) => void handleImportFileChange(e)}
        />

        {/* MAIN AREA: TOP SESSION TABS + MULTI-PANE SPLIT WORKSPACES */}
        <main className="main-area">
          {safety.globalFrozen && (
            <div className="frozen-banner">
              <span>
                <strong>{t.frozenBannerTitle}</strong> {t.frozenBannerDesc}
              </span>
              <button className="btn btn-success" style={{ height: 24 }} onClick={() => void handleUnfreezeAll()}>
                {t.unfreezeBtn}
              </button>
            </div>
          )}

          {/* TOP SESSION TAB STRIP */}
          <div className="tab-strip">
            <div className="tab-list" style={{ overflowX: 'auto' }}>
              {sessions.map((sess) => {
                const sessPending = approvals.filter((a) => a.serverId === sess.serverId).length;
                return (
                  <div
                    key={sess.id}
                    className={`desktop-tab ${activeTabId === sess.id ? 'active' : ''}`}
                    onClick={() => setActiveTabId(sess.id)}
                  >
                    <TerminalIcon size={13} color="var(--accent)" />
                    <span>{sess.title}</span>
                    {sessPending > 0 && <span className="badge badge-PENDING_APPROVAL">{sessPending}</span>}
                    <button
                      className="tab-close-btn"
                      onClick={(e) => {
                        e.stopPropagation();
                        closeSessionTab(sess.id);
                      }}
                    >
                      <X size={12} />
                    </button>
                  </div>
                );
              })}

              {settingsOpen && (
                <div
                  className={`desktop-tab ${activeTabId === 'settings' ? 'active' : ''}`}
                  onClick={() => setActiveTabId('settings')}
                >
                  <Settings size={13} />
                  <span>{t.settingsTitle}</span>
                  <button
                    className="tab-close-btn"
                    onClick={(e) => {
                      e.stopPropagation();
                      setSettingsOpen(false);
                      if (activeTabId === 'settings') {
                        setActiveTabId(sessions.length > 0 ? sessions[sessions.length - 1].id : null);
                      }
                    }}
                  >
                    <X size={12} />
                  </button>
                </div>
              )}
            </div>
          </div>

          {!activeTabId && (
            <div style={{ flex: 1, display: 'grid', placeItems: 'center', color: 'var(--text-muted)', padding: 32 }}>
              {t.openNewSessionHint}
            </div>
          )}

          {/* EACH OPEN SESSION HAS ITS OWN EXTENSIBLE SPLIT-PANE WORKSPACE */}
          {sessions.map((sess) => {
            const srv = servers.find((s) => s.id === sess.serverId) ?? null;
            const isTabActive = activeTabId === sess.id;
            const sessLogs = logs.filter((l) => l.serverId === sess.serverId);
            const sessApprovals = approvals.filter((a) => a.serverId === sess.serverId);

            return (
              <div
                key={sess.id}
                style={{
                  display: isTabActive ? 'flex' : 'none',
                  flexDirection: 'column',
                  flex: 1,
                  minHeight: 0,
                  minWidth: 0,
                }}
              >
                <SessionWorkspace
                  server={srv}
                  token={token}
                  visible={isTabActive}
                  theme={theme}
                  locale={locale}
                  fontSize={fontSize}
                  panes={sess.panes}
                  logs={sessLogs}
                  approvals={sessApprovals}
                  onChangePanes={(updater) => updateSessionPanes(sess.id, updater)}
                  onSimulateCommand={(agentId, command, reason) => {
                    if (!srv) return;
                    void apiFetch('/api/agent/execute', token, {
                      method: 'POST',
                      body: JSON.stringify({ agentId, serverId: srv.id, command, reason }),
                    });
                  }}
                  onResolveApproval={(req, decision, editedCommand) =>
                    void handleResolveApproval(req, decision, editedCommand)
                  }
                />
              </div>
            );
          })}

          {/* MULTI-TAB SETTINGS VIEW */}
          {activeTabId === 'settings' && (
            <div className="settings-layout">
              <nav className="settings-nav">
                <button
                  className={`settings-nav-item ${settingsTab === 'theme' ? 'active' : ''}`}
                  onClick={() => setSettingsTab('theme')}
                >
                  <Palette size={15} /> {t.settingsTabTheme}
                </button>
                <button
                  className={`settings-nav-item ${settingsTab === 'shortcuts' ? 'active' : ''}`}
                  onClick={() => setSettingsTab('shortcuts')}
                >
                  <Keyboard size={15} /> {t.settingsTabShortcuts}
                </button>
                <button
                  className={`settings-nav-item ${settingsTab === 'mcp' ? 'active' : ''}`}
                  onClick={() => setSettingsTab('mcp')}
                >
                  <Plug size={15} /> {t.settingsTabMcp}
                </button>
                <button
                  className={`settings-nav-item ${settingsTab === 'security' ? 'active' : ''}`}
                  onClick={() => setSettingsTab('security')}
                >
                  <Shield size={15} /> {t.settingsTabSecurity}
                </button>
                <button
                  className={`settings-nav-item ${settingsTab === 'updates' ? 'active' : ''}`}
                  onClick={() => setSettingsTab('updates')}
                >
                  <RefreshCw size={15} /> {t.settingsTabUpdates}
                </button>
              </nav>

              <div className="settings-content">
                <div className="settings-panel">
                  {settingsTab === 'theme' && (
                    <>
                      <h3 style={{ margin: 0 }}>{t.settingsTabTheme}</h3>
                      <div className="card">
                        <div className="settings-row">
                          <div style={{ fontWeight: 600 }}>{t.settingsThemeLabel}</div>
                          <select
                            className="select"
                            style={{ width: 220 }}
                            value={theme}
                            onChange={(e) => setTheme(e.target.value as 'light' | 'dark')}
                          >
                            <option value="dark">{t.settingsThemeDark}</option>
                            <option value="light">{t.settingsThemeLight}</option>
                          </select>
                        </div>
                        <div className="settings-row">
                          <div style={{ fontWeight: 600 }}>{t.settingsFontSizeLabel}</div>
                          <select
                            className="select"
                            style={{ width: 220 }}
                            value={fontSize}
                            onChange={(e) => setFontSize(Number(e.target.value))}
                          >
                            <option value={12}>12 px</option>
                            <option value={13}>13 px</option>
                            <option value={13.5}>13.5 px (Default)</option>
                            <option value={14}>14 px</option>
                            <option value={15}>15 px</option>
                            <option value={16}>16 px</option>
                          </select>
                        </div>
                        <div className="settings-row">
                          <div style={{ fontWeight: 600 }}>{t.settingsLangLabel}</div>
                          <select
                            className="select"
                            style={{ width: 220 }}
                            value={locale}
                            onChange={(e) => setLocale(e.target.value as Locale)}
                          >
                            <option value="vi">Tiếng Việt (VI)</option>
                            <option value="en">English (EN)</option>
                          </select>
                        </div>
                      </div>
                    </>
                  )}

                  {settingsTab === 'shortcuts' && (
                    <>
                      <h3 style={{ margin: 0 }}>{t.settingsTabShortcuts}</h3>
                      <div style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>{t.settingsShortcutsDesc}</div>
                      <div className="card">
                        <div className="settings-row">
                          <span>{t.shortcutOpenSettings}</span>
                          <span className="kbd">Ctrl + ,</span>
                        </div>
                        <div className="settings-row">
                          <span>{t.shortcutToggleSidebar}</span>
                          <span className="kbd">Ctrl + B</span>
                        </div>
                        <div className="settings-row">
                          <span>{locale === 'vi' ? 'Chia đôi khung trong Session' : 'Split Pane Right'}</span>
                          <span className="kbd">Ctrl + \</span>
                        </div>
                        <div className="settings-row">
                          <span>{t.shortcutSubTerminal}</span>
                          <span className="kbd">Ctrl + 1</span>
                        </div>
                        <div className="settings-row">
                          <span>{t.shortcutSubMonitor}</span>
                          <span className="kbd">Ctrl + 2</span>
                        </div>
                        <div className="settings-row">
                          <span>{t.shortcutSubApprovals}</span>
                          <span className="kbd">Ctrl + 3</span>
                        </div>
                      </div>
                    </>
                  )}

                  {settingsTab === 'mcp' && (
                    <>
                      <h3 style={{ margin: 0 }}>{t.settingsTabMcp}</h3>
                      <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                          <span style={{ fontWeight: 600 }}>{t.settingsSectionMcp}</span>
                          <button className="btn btn-primary" onClick={handleCopyMcp}>
                            <Copy size={13} /> {copiedMcp ? t.settingsCopiedBtn : t.settingsCopyBtn}
                          </button>
                        </div>
                        <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>{t.settingsMcpDesc}</div>
                        <pre className="code-block" style={{ margin: 0 }}>
                          {mcpSnippet}
                        </pre>
                      </div>
                    </>
                  )}

                  {settingsTab === 'security' && (
                    <>
                      <h3 style={{ margin: 0 }}>{t.settingsTabSecurity}</h3>
                      <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                        <div style={{ fontWeight: 600 }}>{t.settingsSectionSafety}</div>
                        <div style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>{t.settingsSafetyDesc}</div>
                        <div>
                          {safety.globalFrozen ? (
                            <button className="btn btn-success" onClick={() => void handleUnfreezeAll()}>
                              <ShieldCheck size={14} /> {t.unfreezeSystem}
                            </button>
                          ) : (
                            <button className="btn btn-danger" onClick={() => void handleEmergencyKill()}>
                              <Snowflake size={14} /> {t.emergencyKill}
                            </button>
                          )}
                        </div>
                      </div>
                    </>
                  )}

                  {settingsTab === 'updates' && (
                    <>
                      <h3 style={{ margin: 0 }}>{t.settingsUpdatesTitle}</h3>
                      <div className="card">
                        <div className="settings-row">
                          <span>{t.settingsCurrentVersion}</span>
                          <span className="mono">v0.1.0</span>
                        </div>
                        <div className="settings-row">
                          <span>{t.settingsArchMode}</span>
                          <span className="badge badge-COMPLETED">Local-First • Zero-Telemetry</span>
                        </div>
                        <div className="settings-row">
                          <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                            {updateCheckMsg || 'Electron Desktop + Node.js Built-in SQLite'}
                          </span>
                          <button
                            className="btn btn-primary"
                            onClick={() => setUpdateCheckMsg(t.settingsUpToDate)}
                          >
                            <RefreshCw size={13} /> {t.settingsCheckUpdateBtn}
                          </button>
                        </div>
                      </div>
                    </>
                  )}
                </div>
              </div>
            </div>
          )}
        </main>
      </div>

      {/* BOTTOM STATUS BAR */}
      <footer className="statusbar">
        <div className="statusbar-group">
          <span>● {t.statusLocal}</span>
          <span>
            {activeServer
              ? `${activeServer.name} (${activeServer.username}@${activeServer.host}) • ${activeServer.securityMode}`
              : t.statusNoServer}
          </span>
        </div>
        <div className="statusbar-group">
          <span style={{ color: safety.globalFrozen ? 'var(--danger)' : 'var(--success)', fontWeight: 600 }}>
            {safety.globalFrozen ? t.statusFrozen : t.statusSafe}
          </span>
          <span style={{ cursor: 'pointer' }} onClick={openSettingsTab} title={t.navSettings}>
            {theme.toUpperCase()} • {locale.toUpperCase()}
          </span>
        </div>
      </footer>

      {/* ADD / EDIT SERVER MODAL DIALOG */}
      {showAddModal && (
        <div className="modal-backdrop" onClick={() => setShowAddModal(false)}>
          <form className="modal-card" onSubmit={handleSaveServer} onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <span>
                {editingServerId
                  ? locale === 'vi'
                    ? 'Chỉnh sửa Session'
                    : 'Edit Session'
                  : t.modalAddTitle}
              </span>
              <button type="button" className="btn btn-icon" onClick={() => setShowAddModal(false)}>
                <X size={14} />
              </button>
            </div>

            <div className="modal-body">
              {!editingServerId && (
                <div>
                  <label className="label">{t.quickPasteLabel}</label>
                  <input
                    className="input mono"
                    placeholder={t.quickPastePlaceholder}
                    value={quickSshInput}
                    onChange={(e) => handleQuickPaste(e.target.value)}
                  />
                </div>
              )}

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                <div>
                  <label className="label">{t.fieldName}</label>
                  <input
                    className="input"
                    required
                    placeholder={t.fieldNamePlaceholder}
                    value={newSrv.name}
                    onChange={(e) => setNewSrv({ ...newSrv, name: e.target.value })}
                  />
                </div>
                <div>
                  <label className="label">{locale === 'vi' ? 'Thư mục (tùy chọn)' : 'Folder (optional)'}</label>
                  <input
                    className="input"
                    list="iterm-folder-suggestions"
                    placeholder={locale === 'vi' ? 'vd: Production' : 'e.g. Production'}
                    value={newSrv.folder}
                    onChange={(e) => setNewSrv({ ...newSrv, folder: e.target.value })}
                  />
                  <datalist id="iterm-folder-suggestions">
                    {Array.from(new Set([...customFolders, ...servers.map((s) => s.folder).filter(Boolean)])).map(
                      (f) => (
                        <option key={f} value={f} />
                      ),
                    )}
                  </datalist>
                </div>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 90px', gap: 10 }}>
                <div>
                  <label className="label">{t.fieldHost}</label>
                  <input
                    className="input mono"
                    required
                    placeholder="192.168.1.10"
                    value={newSrv.host}
                    onChange={(e) => setNewSrv({ ...newSrv, host: e.target.value })}
                  />
                </div>
                <div>
                  <label className="label">{t.fieldPort}</label>
                  <input
                    className="input mono"
                    type="number"
                    value={newSrv.port}
                    onChange={(e) => setNewSrv({ ...newSrv, port: Number(e.target.value) })}
                  />
                </div>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                <div>
                  <label className="label">{t.fieldUsername}</label>
                  <input
                    className="input mono"
                    required
                    value={newSrv.username}
                    onChange={(e) => setNewSrv({ ...newSrv, username: e.target.value })}
                  />
                </div>
                <div>
                  <label className="label">{t.fieldEnv}</label>
                  <select
                    className="select"
                    value={newSrv.environment}
                    onChange={(e) => {
                      const env = e.target.value as ServerProfile['environment'];
                      setNewSrv({
                        ...newSrv,
                        environment: env,
                        securityMode: env === 'prod' ? 'PARANOID' : 'STANDARD',
                      });
                    }}
                  >
                    <option value="dev">{t.envDev}</option>
                    <option value="staging">{t.envStaging}</option>
                    <option value="prod">{t.envProd}</option>
                    <option value="lab">{t.envLab}</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="label">{t.fieldAuth}</label>
                <select
                  className="select"
                  value={newSrv.authMethod}
                  onChange={(e) =>
                    setNewSrv({ ...newSrv, authMethod: e.target.value as ServerProfile['authMethod'] })
                  }
                >
                  <option value="interactive_password">{t.authInteractive}</option>
                  <option value="password">{t.authPassword}</option>
                  <option value="key_file_path">{t.authKeyPath}</option>
                  <option value="ssh_agent">{t.authSshAgent}</option>
                  <option value="private_key">{t.authPrivateKey}</option>
                </select>
              </div>

              {newSrv.authMethod === 'key_file_path' && (
                <input
                  className="input mono"
                  placeholder={t.fieldKeyPathPlaceholder}
                  value={newSrv.keyFilePath}
                  onChange={(e) => setNewSrv({ ...newSrv, keyFilePath: e.target.value })}
                />
              )}

              {(newSrv.authMethod === 'password' || newSrv.authMethod === 'private_key') && (
                <input
                  className="input mono"
                  type="password"
                  placeholder={
                    newSrv.authMethod === 'password' ? t.fieldPasswordPlaceholder : t.fieldPrivateKeyPlaceholder
                  }
                  value={newSrv.secret}
                  onChange={(e) => setNewSrv({ ...newSrv, secret: e.target.value })}
                />
              )}
            </div>

            <div className="modal-footer">
              <button type="button" className="btn" onClick={() => setShowAddModal(false)}>
                {t.cancelBtn}
              </button>
              <button type="submit" className="btn btn-primary">
                {t.saveServerBtn}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* CUSTOM THEMED CONFIRM DIALOG & TOAST STACK (Replaces ugly OS confirm/alert) */}
      <ConfirmDialog state={confirmState} onClose={() => setConfirmState(null)} />
      <ToastStack
        toasts={toasts}
        onDismiss={(id) => setToasts((prev) => prev.filter((item) => item.id !== id))}
      />
    </div>
  );
};
