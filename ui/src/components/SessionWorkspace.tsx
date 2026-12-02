import React, { useState } from 'react';
import {
  Activity,
  Check,
  Columns2,
  Edit3,
  ShieldAlert,
  Snowflake,
  Terminal as TerminalIcon,
  X,
} from 'lucide-react';
import type { ApprovalRequest, CommandRecord, ServerProfile } from '../api';
import { translations, type Locale } from '../i18n';
import { TerminalPane } from './TerminalPane';

export type SessionTabType = 'terminal' | 'monitor' | 'approvals';

export interface SplitPaneState {
  id: string;
  tabs: SessionTabType[];
  activeTab: SessionTabType;
  weight: number;
}

interface SessionWorkspaceProps {
  server: ServerProfile | null;
  token: string;
  visible: boolean;
  theme: 'light' | 'dark';
  locale: Locale;
  fontSize: number;
  panes: SplitPaneState[];
  logs: CommandRecord[];
  approvals: ApprovalRequest[];
  onChangePanes: (updater: (prev: SplitPaneState[]) => SplitPaneState[]) => void;
  onSimulateCommand: (agentId: string, command: string, reason: string) => void;
  onResolveApproval: (
    req: ApprovalRequest,
    decision: 'APPROVE' | 'EDIT_AND_APPROVE' | 'REJECT' | 'FREEZE_AGENT',
    editedCommand?: string,
  ) => void;
}

/**
 * Extensible Multi-Pane Split Workspace inside each Session (Antigravity IDE / VS Code style).
 * Supports splitting into 2, 3, or more panes, dragging tabs between panes,
 * dropping onto the right edge to create a new split pane, and dragging dividers to resize.
 */
export const SessionWorkspace: React.FC<SessionWorkspaceProps> = ({
  server,
  token,
  visible,
  theme,
  locale,
  fontSize,
  panes,
  logs,
  approvals,
  onChangePanes,
  onSimulateCommand,
  onResolveApproval,
}) => {
  const t = translations[locale];
  const [dragging, setDragging] = useState<{ tab: SessionTabType; fromPaneId: string } | null>(null);
  const [dropTargetPaneId, setDropTargetPaneId] = useState<string | null>(null);
  const [dropRightEdge, setDropRightEdge] = useState(false);
  const [editCommands, setEditCommands] = useState<Record<string, string>>({});

  // Simulator state scoped per session
  const [simAgentId, setSimAgentId] = useState('dev-agent-01');
  const [simCommand, setSimCommand] = useState('uptime');
  const [simReason, setSimReason] = useState(locale === 'vi' ? 'Kiểm tra trạng thái máy chủ' : 'Check server health');

  const getTabLabel = (tab: SessionTabType) => {
    if (tab === 'terminal') return t.tabTerminal;
    if (tab === 'monitor') return `${t.tabMonitor} (${logs.length})`;
    return `${t.approvalsBtn} (${approvals.length})`;
  };

  const getTabIcon = (tab: SessionTabType) => {
    if (tab === 'terminal') return <TerminalIcon size={12.5} />;
    if (tab === 'monitor') return <Activity size={12.5} />;
    return <ShieldAlert size={12.5} color={approvals.length > 0 ? 'var(--warning)' : undefined} />;
  };

  const moveTabToPane = (tab: SessionTabType, fromPaneId: string, toPaneId: string) => {
    if (fromPaneId === toPaneId) return;
    onChangePanes((prev) => {
      const next = prev
        .map((p) => {
          if (p.id === fromPaneId) {
            const remaining = p.tabs.filter((x) => x !== tab);
            return {
              ...p,
              tabs: remaining,
              activeTab: remaining.includes(p.activeTab) ? p.activeTab : (remaining[0] ?? p.activeTab),
            };
          }
          if (p.id === toPaneId) {
            const merged = p.tabs.includes(tab) ? p.tabs : [...p.tabs, tab];
            return { ...p, tabs: merged, activeTab: tab };
          }
          return p;
        })
        .filter((p) => p.tabs.length > 0);
      return next.length > 0 ? next : prev;
    });
  };

  const splitTabToNewPane = (tab: SessionTabType, fromPaneId: string) => {
    onChangePanes((prev) => {
      const source = prev.find((p) => p.id === fromPaneId);
      if (!source || source.tabs.length <= 1) return prev;
      const newPane: SplitPaneState = {
        id: `pane_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
        tabs: [tab],
        activeTab: tab,
        weight: 1,
      };
      return [
        ...prev.map((p) => {
          if (p.id !== fromPaneId) return p;
          const remaining = p.tabs.filter((x) => x !== tab);
          return {
            ...p,
            tabs: remaining,
            activeTab: remaining.includes(p.activeTab) ? p.activeTab : remaining[0],
          };
        }),
        newPane,
      ];
    });
  };

  const splitNextTabFromPane = (paneId: string) => {
    const pane = panes.find((p) => p.id === paneId);
    if (!pane || pane.tabs.length <= 1) return;
    // Prefer splitting out a non-terminal tab (monitor/approvals) so terminal stays on the left
    const candidate = pane.tabs.find((x) => x !== pane.activeTab) ?? pane.tabs[pane.tabs.length - 1];
    splitTabToNewPane(candidate, paneId);
  };

  const closePane = (paneId: string) => {
    onChangePanes((prev) => {
      if (prev.length <= 1) return prev;
      const closing = prev.find((p) => p.id === paneId);
      const remaining = prev.filter((p) => p.id !== paneId);
      if (!closing) return prev;
      // Merge tabs back into the previous pane so no view is ever lost
      const mergedFirst = {
        ...remaining[0],
        tabs: Array.from(new Set([...remaining[0].tabs, ...closing.tabs])),
      };
      return [mergedFirst, ...remaining.slice(1)];
    });
  };

  const startResize = (leftIndex: number, startX: number, containerWidth: number) => {
    const startLeft = panes[leftIndex].weight;
    const startRight = panes[leftIndex + 1].weight;
    const totalWeight = panes.reduce((sum, p) => sum + p.weight, 0);

    const onMove = (ev: MouseEvent) => {
      const deltaPx = ev.clientX - startX;
      const deltaWeight = (deltaPx / Math.max(containerWidth, 300)) * totalWeight;
      const nextLeft = Math.max(0.35, startLeft + deltaWeight);
      const nextRight = Math.max(0.35, startRight - deltaWeight);
      onChangePanes((prev) =>
        prev.map((p, idx) =>
          idx === leftIndex ? { ...p, weight: nextLeft } : idx === leftIndex + 1 ? { ...p, weight: nextRight } : p,
        ),
      );
    };

    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };

    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const renderMonitorContent = () => (
    <div style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0 }}>
      {server && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            onSimulateCommand(simAgentId, simCommand, simReason);
          }}
          style={{
            padding: '8px 10px',
            borderBottom: '1px solid var(--border)',
            background: 'var(--bg-surface)',
            display: 'flex',
            flexWrap: 'wrap',
            gap: 6,
          }}
        >
          <input
            className="input mono"
            style={{ width: 115, flex: '0 0 auto' }}
            value={simAgentId}
            onChange={(e) => setSimAgentId(e.target.value)}
            placeholder={t.simAgentPlaceholder}
          />
          <input
            className="input mono"
            style={{ flex: '1 1 160px' }}
            value={simCommand}
            onChange={(e) => setSimCommand(e.target.value)}
            placeholder={t.simCmdPlaceholder}
          />
          <input
            className="input"
            style={{ flex: '1 1 150px' }}
            value={simReason}
            onChange={(e) => setSimReason(e.target.value)}
            placeholder={t.simReasonPlaceholder}
          />
          <button type="submit" className="btn btn-primary">
            {t.simSendBtn}
          </button>
        </form>
      )}

      <div className="scroll-area" style={{ padding: 10 }}>
        {logs.length === 0 && (
          <div style={{ textAlign: 'center', padding: 28, color: 'var(--text-muted)', fontSize: 12.5 }}>
            <div style={{ fontWeight: 600, marginBottom: 4 }}>{t.noLogsTitle}</div>
            <div>{t.noLogsDesc}</div>
          </div>
        )}

        {logs.map((log) => (
          <div key={log.id} className="card" style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                <span className={`badge badge-${log.status}`}>{log.status}</span>
                <span className={`badge badge-${log.riskLevel}`}>{log.riskLevel}</span>
                <strong style={{ fontSize: 12 }}>{log.agentId}</strong>
              </div>
              <span className="mono" style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                {new Date(log.createdAt).toLocaleTimeString()}
                {log.durationMs !== undefined ? ` • ${log.durationMs}ms` : ''}
              </span>
            </div>
            <div className="code-block" style={{ fontWeight: 600 }}>
              $ {log.executedCommand}
            </div>
            <div style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>
              <strong>{t.reasonLabel}</strong> {log.reason}
              {log.approvedBy && (
                <span style={{ marginLeft: 10 }}>
                  <strong>{t.approvedByLabel}</strong> {log.approvedBy}
                </span>
              )}
            </div>
            {(log.stdout || log.stderr) && (
              <div className="code-block">
                {log.stdout}
                {log.stderr && <span style={{ color: 'var(--danger)' }}>{log.stderr}</span>}
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  );

  const renderApprovalsContent = () => (
    <div className="scroll-area" style={{ padding: 12 }}>
      {approvals.length === 0 ? (
        <div style={{ textAlign: 'center', padding: 32, color: 'var(--text-muted)', fontSize: 12.5 }}>
          {t.noPendingApprovals}
        </div>
      ) : (
        approvals.map((req) => (
          <div
            key={req.id}
            className="card"
            style={{
              borderColor: req.evaluation.riskLevel === 'CRITICAL' ? 'var(--danger)' : 'var(--warning)',
              display: 'flex',
              flexDirection: 'column',
              gap: 9,
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span className={`badge badge-${req.evaluation.riskLevel}`}>{req.evaluation.riskLevel}</span>
              <span className="mono" style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                {new Date(req.createdAt).toLocaleTimeString()}
              </span>
            </div>
            <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
              <strong>{req.agentId}</strong> {t.agentRequests}
            </div>
            <textarea
              className="input mono"
              rows={3}
              value={editCommands[req.id] ?? req.command}
              onChange={(e) => setEditCommands((prev) => ({ ...prev, [req.id]: e.target.value }))}
            />
            <div style={{ fontSize: 12 }}>
              <strong>{t.reasonLabel}</strong> {req.reason}
            </div>
            <ul style={{ margin: 0, paddingLeft: 16, fontSize: 11.5, color: 'var(--warning)' }}>
              {req.evaluation.reasons.map((r, i) => (
                <li key={i}>{r}</li>
              ))}
            </ul>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              <button className="btn btn-success" onClick={() => onResolveApproval(req, 'APPROVE')}>
                <Check size={13} /> {t.approveBtn}
              </button>
              <button
                className="btn btn-primary"
                disabled={!(editCommands[req.id] && editCommands[req.id] !== req.command)}
                onClick={() => onResolveApproval(req, 'EDIT_AND_APPROVE', editCommands[req.id])}
              >
                <Edit3 size={13} /> {t.editApproveBtn}
              </button>
              <button className="btn btn-warning" onClick={() => onResolveApproval(req, 'REJECT')}>
                <X size={13} /> {t.rejectBtn}
              </button>
              <button className="btn btn-danger" onClick={() => onResolveApproval(req, 'FREEZE_AGENT')}>
                <Snowflake size={13} /> {t.freezeAgentBtn}
              </button>
            </div>
          </div>
        ))
      )}
    </div>
  );

  return (
    <div className="split-container" style={{ position: 'relative' }}>
      {panes.map((pane, idx) => (
        <React.Fragment key={pane.id}>
          <div
            className={`split-pane ${dropTargetPaneId === pane.id ? 'drop-highlight' : ''}`}
            style={{ flex: `${pane.weight} 1 0` }}
            onDragOver={(e) => {
              if (!dragging) return;
              e.preventDefault();
              setDropTargetPaneId(pane.id);
            }}
            onDragLeave={() => {
              if (dropTargetPaneId === pane.id) setDropTargetPaneId(null);
            }}
            onDrop={(e) => {
              e.preventDefault();
              if (dragging) {
                moveTabToPane(dragging.tab, dragging.fromPaneId, pane.id);
              }
              setDragging(null);
              setDropTargetPaneId(null);
              setDropRightEdge(false);
            }}
          >
            {/* Pane Tab Header (Draggable Tabs + Split Button) */}
            <div className="pane-tabbar">
              <div className="pane-tablist">
                {pane.tabs.map((tab) => (
                  <button
                    key={tab}
                    draggable
                    onDragStart={() => setDragging({ tab, fromPaneId: pane.id })}
                    onDragEnd={() => {
                      setDragging(null);
                      setDropTargetPaneId(null);
                      setDropRightEdge(false);
                    }}
                    className={`pane-tab ${pane.activeTab === tab ? 'active' : ''}`}
                    onClick={() =>
                      onChangePanes((prev) =>
                        prev.map((p) => (p.id === pane.id ? { ...p, activeTab: tab } : p)),
                      )
                    }
                    title={locale === 'vi' ? 'Kéo thả sang ô khác hoặc mép phải để chia khung' : 'Drag to another pane or right edge to split'}
                  >
                    {getTabIcon(tab)}
                    <span>{getTabLabel(tab)}</span>
                  </button>
                ))}
              </div>

              <div className="pane-actions">
                {pane.tabs.length > 1 && (
                  <button
                    className="pane-action-btn"
                    onClick={() => splitNextTabFromPane(pane.id)}
                    title={locale === 'vi' ? 'Chia đôi khung (Split Right)' : 'Split Pane Right'}
                  >
                    <Columns2 size={13} />
                  </button>
                )}
                {panes.length > 1 && (
                  <button
                    className="pane-action-btn"
                    onClick={() => closePane(pane.id)}
                    title={locale === 'vi' ? 'Đóng khung này (gộp tab lại)' : 'Close Split Pane'}
                  >
                    <X size={13} />
                  </button>
                )}
              </div>
            </div>

            {/* Pane Body — Terminal kept mounted whenever present in this pane */}
            <div className="pane-body">
              {pane.tabs.includes('terminal') && (
                <div
                  style={{
                    display: pane.activeTab === 'terminal' ? 'flex' : 'none',
                    flexDirection: 'column',
                    flex: 1,
                    minHeight: 0,
                    minWidth: 0,
                  }}
                >
                  <TerminalPane
                    server={server}
                    token={token}
                    visible={visible && pane.activeTab === 'terminal'}
                    theme={theme}
                    locale={locale}
                    fontSize={fontSize}
                  />
                </div>
              )}
              {pane.activeTab === 'monitor' && renderMonitorContent()}
              {pane.activeTab === 'approvals' && renderApprovalsContent()}
            </div>
          </div>

          {/* Resizable Vertical Divider between Split Panes */}
          {idx < panes.length - 1 && (
            <div
              className="split-resizer"
              onMouseDown={(e) => {
                const parentWidth = (e.currentTarget.parentElement?.clientWidth ?? 1000);
                startResize(idx, e.clientX, parentWidth);
              }}
            />
          )}
        </React.Fragment>
      ))}

      {/* Right-Edge Drop Zone: Drag any tab here to create a new Split Pane (2, 3+ panes!) */}
      {dragging && (
        <div
          className={`split-drop-edge ${dropRightEdge ? 'active' : ''}`}
          onDragOver={(e) => {
            e.preventDefault();
            setDropRightEdge(true);
            setDropTargetPaneId(null);
          }}
          onDragLeave={() => setDropRightEdge(false)}
          onDrop={(e) => {
            e.preventDefault();
            splitTabToNewPane(dragging.tab, dragging.fromPaneId);
            setDragging(null);
            setDropRightEdge(false);
          }}
        >
          <span>{locale === 'vi' ? '+ Thả vào đây để chia thêm khung' : '+ Drop here to split pane'}</span>
        </div>
      )}
    </div>
  );
};
