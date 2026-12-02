import React, { useEffect, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Copy,
  Download,
  Edit3,
  Folder,
  FolderOpen,
  FolderPlus,
  KeyRound,
  Play,
  Plus,
  Search,
  Shield,
  Trash2,
  Upload,
  Users,
  X,
} from 'lucide-react';
import type { ApprovalRequest, ServerProfile } from '../api';
import type { Locale } from '../i18n';

interface SessionTreeProps {
  width: number;
  servers: ServerProfile[];
  folders: string[];
  approvals: ApprovalRequest[];
  activeServerId: string | null;
  locale: Locale;
  onOpenSession: (srv: ServerProfile, forceNew?: boolean) => void;
  onOpenFolderSessions: (folderName: string) => void;
  onNewSession: (defaultFolder?: string) => void;
  onEditSession: (srv: ServerProfile) => void;
  onDuplicateSession: (srv: ServerProfile) => void;
  onDeleteSession: (srv: ServerProfile) => void;
  onChangeSecurityMode: (srv: ServerProfile, mode: ServerProfile['securityMode']) => void;
  onMoveSessionToFolder: (srv: ServerProfile, targetFolder: string) => void;
  onCreateFolder: (name: string) => void;
  onRenameFolder: (oldName: string, newName: string) => void;
  onDeleteFolder: (folderName: string) => void;
  onExportSessions: (folderName?: string, singleServer?: ServerProfile) => void;
  onImportSessions: (defaultFolder?: string) => void;
}

type ContextTarget =
  | { kind: 'root'; x: number; y: number }
  | { kind: 'folder'; folder: string; x: number; y: number }
  | { kind: 'session'; server: ServerProfile; x: number; y: number }
  | null;

export const SessionTree: React.FC<SessionTreeProps> = ({
  width,
  servers,
  folders,
  approvals,
  activeServerId,
  locale,
  onOpenSession,
  onOpenFolderSessions,
  onNewSession,
  onEditSession,
  onDuplicateSession,
  onDeleteSession,
  onChangeSecurityMode,
  onMoveSessionToFolder,
  onCreateFolder,
  onRenameFolder,
  onDeleteFolder,
  onExportSessions,
  onImportSessions,
}) => {
  const isVi = locale === 'vi';
  const [filter, setFilter] = useState('');
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [draggingServerId, setDraggingServerId] = useState<string | null>(null);
  const [dropTargetFolder, setDropTargetFolder] = useState<string | null>(null);
  const [ctx, setCtx] = useState<ContextTarget>(null);
  const [folderModal, setFolderModal] = useState<{ mode: 'create' | 'rename'; oldName?: string; value: string } | null>(
    null,
  );
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const close = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setCtx(null);
      }
    };
    window.addEventListener('mousedown', close);
    return () => window.removeEventListener('mousedown', close);
  }, []);

  const q = filter.trim().toLowerCase();
  const visibleServers = servers.filter((s) => {
    if (!q) return true;
    return (
      s.name.toLowerCase().includes(q) ||
      s.host.toLowerCase().includes(q) ||
      s.username.toLowerCase().includes(q) ||
      (s.folder || '').toLowerCase().includes(q)
    );
  });

  // Merge explicitly created empty folders + folders present on servers
  const allFolders = Array.from(
    new Set([...folders, ...visibleServers.map((s) => s.folder).filter(Boolean)]),
  ).sort((a, b) => a.localeCompare(b));

  const rootServers = visibleServers.filter((s) => !s.folder);

  const openContext = (e: React.MouseEvent, target: NonNullable<ContextTarget>) => {
    e.preventDefault();
    e.stopPropagation();
    const x = Math.min(e.clientX, window.innerWidth - 240);
    const y = Math.min(e.clientY, window.innerHeight - 300);
    setCtx({ ...target, x, y } as ContextTarget);
  };

  const handleDropToFolder = (e: React.DragEvent, targetFolder: string) => {
    e.preventDefault();
    e.stopPropagation();
    const srvId = draggingServerId || e.dataTransfer.getData('text/plain');
    setDraggingServerId(null);
    setDropTargetFolder(null);
    if (!srvId) return;
    const srv = servers.find((s) => s.id === srvId);
    if (!srv || (srv.folder || '') === targetFolder) return;
    if (targetFolder) {
      setCollapsed((prev) => ({ ...prev, [targetFolder]: false }));
    }
    onMoveSessionToFolder(srv, targetFolder);
  };

  const renderSessionRow = (srv: ServerProfile, indentPx: number) => {
    const pending = approvals.filter((a) => a.serverId === srv.id).length;
    return (
      <div
        key={srv.id}
        draggable
        onDragStart={(e) => {
          setDraggingServerId(srv.id);
          e.dataTransfer.setData('text/plain', srv.id);
          e.dataTransfer.effectAllowed = 'move';
        }}
        onDragEnd={() => {
          setDraggingServerId(null);
          setDropTargetFolder(null);
        }}
        className={`tree-row ${activeServerId === srv.id ? 'active' : ''}`}
        style={{ paddingLeft: indentPx, opacity: draggingServerId === srv.id ? 0.5 : 1 }}
        onClick={() => onOpenSession(srv, false)}
        onDoubleClick={() => onOpenSession(srv, true)}
        onContextMenu={(e) => openContext(e, { kind: 'session', server: srv, x: e.clientX, y: e.clientY })}
        title={`${srv.name} — ${srv.username}@${srv.host}:${srv.port} (${srv.securityMode})`}
      >
        <KeyRound size={13} color="var(--warning)" style={{ flexShrink: 0 }} />
        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>
          {srv.name} <span className="tree-row-sub">({srv.username}@{srv.host})</span>
        </span>
        <span style={{ marginLeft: 'auto', display: 'inline-flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
          {pending > 0 && <span className="badge badge-PENDING_APPROVAL">{pending}</span>}
          <span className={`badge badge-${srv.environment}`} style={{ fontSize: 9.5, padding: '1px 5px' }}>
            {srv.environment}
          </span>
        </span>
      </div>
    );
  };

  return (
    <aside className="explorer" style={{ width }}>
      <div className="pane-header">
        <span>{isVi ? 'Quản lý Session' : 'User Sessions'}</span>
        <div style={{ display: 'flex', gap: 4 }}>
          <button
            className="btn btn-icon"
            style={{ width: 24, height: 24 }}
            title={isVi ? 'Tạo thư mục mới' : 'New folder'}
            onClick={() => setFolderModal({ mode: 'create', value: '' })}
          >
            <FolderPlus size={13} />
          </button>
          <button
            className="btn btn-icon btn-primary"
            style={{ width: 24, height: 24 }}
            title={isVi ? 'Thêm Session mới' : 'New session'}
            onClick={() => onNewSession('')}
          >
            <Plus size={14} />
          </button>
        </div>
      </div>

      <div style={{ padding: '7px 8px 4px' }}>
        <div style={{ position: 'relative' }}>
          <Search size={12.5} style={{ position: 'absolute', left: 9, top: 8, color: 'var(--text-muted)' }} />
          <input
            className="input"
            style={{ paddingLeft: 27, height: 28, fontSize: 12 }}
            placeholder={isVi ? 'Tìm nhanh session...' : 'Quick filter sessions...'}
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          />
        </div>
      </div>

      {/* TREE ROOT */}
      <div
        className="tree-root"
        onContextMenu={(e) => openContext(e, { kind: 'root', x: e.clientX, y: e.clientY })}
      >
        {/* Root Node: User sessions (drop here to move session out to root) */}
        <div
          className="tree-row"
          style={{
            fontWeight: 600,
            outline: dropTargetFolder === '__ROOT__' ? '1.5px dashed var(--accent)' : undefined,
            background: dropTargetFolder === '__ROOT__' ? 'var(--accent-soft)' : undefined,
          }}
          onDragOver={(e) => {
            if (!draggingServerId) return;
            e.preventDefault();
            setDropTargetFolder('__ROOT__');
          }}
          onDragLeave={() => {
            if (dropTargetFolder === '__ROOT__') setDropTargetFolder(null);
          }}
          onDrop={(e) => handleDropToFolder(e, '')}
          onContextMenu={(e) => openContext(e, { kind: 'root', x: e.clientX, y: e.clientY })}
        >
          <Users size={14} color="var(--accent)" />
          <span>User sessions</span>
          <span style={{ marginLeft: 'auto', fontSize: 11, color: 'var(--text-muted)' }}>{servers.length}</span>
        </div>

        {/* Folders */}
        {allFolders.map((folderName) => {
          const isClosed = Boolean(collapsed[folderName]);
          const folderServers = visibleServers.filter((s) => s.folder === folderName);
          const isDropHere = dropTargetFolder === folderName;
          return (
            <React.Fragment key={folderName}>
              <div
                className="tree-row"
                style={{
                  paddingLeft: 16,
                  fontWeight: 500,
                  outline: isDropHere ? '1.5px dashed var(--accent)' : undefined,
                  background: isDropHere ? 'var(--accent-soft)' : undefined,
                }}
                onDragOver={(e) => {
                  if (!draggingServerId) return;
                  e.preventDefault();
                  setDropTargetFolder(folderName);
                }}
                onDragLeave={() => {
                  if (dropTargetFolder === folderName) setDropTargetFolder(null);
                }}
                onDrop={(e) => handleDropToFolder(e, folderName)}
                onClick={() => setCollapsed((prev) => ({ ...prev, [folderName]: !prev[folderName] }))}
                onContextMenu={(e) =>
                  openContext(e, { kind: 'folder', folder: folderName, x: e.clientX, y: e.clientY })
                }
              >
                {isClosed ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
                {isClosed ? (
                  <Folder size={14} color="var(--accent)" />
                ) : (
                  <FolderOpen size={14} color="var(--accent)" />
                )}
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{folderName}</span>
                <span style={{ marginLeft: 'auto', fontSize: 11, color: 'var(--text-muted)' }}>
                  {folderServers.length}
                </span>
              </div>
              {!isClosed && folderServers.map((srv) => renderSessionRow(srv, 34))}
            </React.Fragment>
          );
        })}

        {/* Unfiled Root Sessions */}
        {rootServers.map((srv) => renderSessionRow(srv, 20))}

        {servers.length === 0 && (
          <div style={{ textAlign: 'center', padding: 18, color: 'var(--text-muted)', fontSize: 12 }}>
            {isVi
              ? 'Chuột phải hoặc bấm + để tạo Session / Thư mục đầu tiên.'
              : 'Right-click or press + to create your first Session or Folder.'}
          </div>
        )}
      </div>

      {/* RIGHT-CLICK CONTEXT MENU (MobaXterm Style) */}
      {ctx && (
        <div ref={menuRef} className="context-menu" style={{ left: ctx.x, top: ctx.y }}>
          {ctx.kind === 'root' && (
            <>
              <button className="context-item" onClick={() => { setCtx(null); onNewSession(''); }}>
                <Plus size={14} /> {isVi ? 'Tạo Session mới' : 'New session'}
              </button>
              <button
                className="context-item"
                onClick={() => { setCtx(null); setFolderModal({ mode: 'create', value: '' }); }}
              >
                <FolderPlus size={14} /> {isVi ? 'Tạo thư mục mới' : 'New folder'}
              </button>
              <div className="context-sep" />
              <button className="context-item" onClick={() => { setCtx(null); onImportSessions(''); }}>
                <Upload size={14} /> {isVi ? 'Nhập sessions từ file JSON' : 'Import sessions from file'}
              </button>
              <button className="context-item" onClick={() => { setCtx(null); onExportSessions(); }}>
                <Download size={14} /> {isVi ? 'Xuất tất cả sessions (JSON)' : 'Export all sessions to file'}
              </button>
              <div className="context-sep" />
              <button
                className="context-item"
                onClick={() => {
                  const next: Record<string, boolean> = {};
                  for (const f of allFolders) next[f] = true;
                  setCollapsed(next);
                  setCtx(null);
                }}
              >
                <Folder size={14} /> {isVi ? 'Thu gọn tất cả thư mục' : 'Collapse all folders'}
              </button>
            </>
          )}

          {ctx.kind === 'folder' && (
            <>
              <button className="context-item" onClick={() => { setCtx(null); onNewSession(ctx.folder); }}>
                <Plus size={14} /> {isVi ? 'Thêm Session vào thư mục này' : 'New session in folder'}
              </button>
              <button
                className="context-item"
                onClick={() => { setCtx(null); onOpenFolderSessions(ctx.folder); }}
              >
                <Play size={14} /> {isVi ? 'Mở tất cả Session trong thư mục' : 'Execute all sessions from folder'}
              </button>
              <div className="context-sep" />
              <button
                className="context-item"
                onClick={() => {
                  setCtx(null);
                  setFolderModal({ mode: 'rename', oldName: ctx.folder, value: ctx.folder });
                }}
              >
                <Edit3 size={14} /> {isVi ? 'Đổi tên thư mục' : 'Rename folder'}
              </button>
              <button className="context-item" onClick={() => { setCtx(null); onImportSessions(ctx.folder); }}>
                <Upload size={14} /> {isVi ? 'Nhập sessions vào thư mục này' : 'Import sessions into folder'}
              </button>
              <button className="context-item" onClick={() => { setCtx(null); onExportSessions(ctx.folder); }}>
                <Download size={14} /> {isVi ? 'Xuất sessions của thư mục này' : 'Export sessions from folder'}
              </button>
              <div className="context-sep" />
              <button
                className="context-item danger"
                onClick={() => { setCtx(null); onDeleteFolder(ctx.folder); }}
              >
                <Trash2 size={14} /> {isVi ? 'Xóa thư mục' : 'Delete folder'}
              </button>
            </>
          )}

          {ctx.kind === 'session' && (
            <>
              <button className="context-item" onClick={() => { setCtx(null); onOpenSession(ctx.server, false); }}>
                <Play size={14} color="var(--success)" /> {isVi ? 'Mở Session (Execute)' : 'Execute / Open'}
              </button>
              <button className="context-item" onClick={() => { setCtx(null); onOpenSession(ctx.server, true); }}>
                <Plus size={14} /> {isVi ? 'Mở thêm Tab mới' : 'Open in new tab'}
              </button>
              <div className="context-sep" />
              <button className="context-item" onClick={() => { setCtx(null); onEditSession(ctx.server); }}>
                <Edit3 size={14} /> {isVi ? 'Chỉnh sửa Session' : 'Edit session'}
              </button>
              <button className="context-item" onClick={() => { setCtx(null); onDuplicateSession(ctx.server); }}>
                <Copy size={14} /> {isVi ? 'Nhân bản Session' : 'Duplicate session'}
              </button>
              <button className="context-item" onClick={() => { setCtx(null); onExportSessions(undefined, ctx.server); }}>
                <Download size={14} /> {isVi ? 'Lưu Session ra file JSON' : 'Save session to file'}
              </button>
              <div className="context-sep" />
              {(['PARANOID', 'STANDARD', 'RELAXED'] as const).map((mode) => (
                <button
                  key={mode}
                  className="context-item"
                  onClick={() => {
                    setCtx(null);
                    onChangeSecurityMode(ctx.server, mode);
                  }}
                >
                  <Shield
                    size={13}
                    color={ctx.server.securityMode === mode ? 'var(--accent)' : 'var(--text-muted)'}
                  />
                  <span>
                    {mode} {ctx.server.securityMode === mode ? '✓' : ''}
                  </span>
                </button>
              ))}
              <div className="context-sep" />
              <button
                className="context-item danger"
                onClick={() => { setCtx(null); onDeleteSession(ctx.server); }}
              >
                <Trash2 size={14} /> {isVi ? 'Xóa Session' : 'Delete session'}
              </button>
            </>
          )}
        </div>
      )}

      {/* CREATE / RENAME FOLDER MODAL */}
      {folderModal && (
        <div className="modal-backdrop" onClick={() => setFolderModal(null)}>
          <form
            className="modal-card"
            style={{ maxWidth: 380 }}
            onClick={(e) => e.stopPropagation()}
            onSubmit={(e) => {
              e.preventDefault();
              const clean = folderModal.value.trim();
              if (!clean) return;
              if (folderModal.mode === 'create') {
                onCreateFolder(clean);
              } else if (folderModal.oldName) {
                onRenameFolder(folderModal.oldName, clean);
              }
              setFolderModal(null);
            }}
          >
            <div className="modal-header">
              <span>
                {folderModal.mode === 'create'
                  ? isVi
                    ? 'Tạo thư mục Session mới'
                    : 'New Session Folder'
                  : isVi
                    ? 'Đổi tên thư mục'
                    : 'Rename Folder'}
              </span>
              <button type="button" className="btn btn-icon" onClick={() => setFolderModal(null)}>
                <X size={14} />
              </button>
            </div>
            <div className="modal-body">
              <input
                className="input"
                autoFocus
                required
                placeholder={isVi ? 'vd: Production, Khách hàng, Lab...' : 'e.g. Production, Personal...'}
                value={folderModal.value}
                onChange={(e) => setFolderModal({ ...folderModal, value: e.target.value })}
              />
            </div>
            <div className="modal-footer">
              <button type="button" className="btn" onClick={() => setFolderModal(null)}>
                {isVi ? 'Hủy' : 'Cancel'}
              </button>
              <button type="submit" className="btn btn-primary">
                {isVi ? 'Lưu' : 'Save'}
              </button>
            </div>
          </form>
        </div>
      )}
    </aside>
  );
};
