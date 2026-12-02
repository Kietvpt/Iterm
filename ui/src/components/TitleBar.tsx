import React, { useEffect, useRef, useState } from 'react';
import {
  Columns2,
  Minus,
  PanelLeft,
  Square,
  X,
} from 'lucide-react';
import type { Locale } from '../i18n';

declare global {
  interface Window {
    itermDesktop?: {
      isDesktopApp: boolean;
      platform: string;
      minimize: () => Promise<void>;
      toggleMaximize: () => Promise<boolean>;
      close: () => Promise<void>;
    };
  }
}

interface TitleBarProps {
  title: string;
  locale: Locale;
  explorerOpen: boolean;
  globalFrozen: boolean;
  onToggleExplorer: () => void;
  onAddServer: () => void;
  onOpenSettings: () => void;
  onSplitActiveSession: () => void;
  onEmergencyToggle: () => void;
  onReload: () => void;
}

type MenuKey = 'file' | 'session' | 'view' | 'security' | 'help' | null;

export const TitleBar: React.FC<TitleBarProps> = ({
  title,
  locale,
  explorerOpen,
  globalFrozen,
  onToggleExplorer,
  onAddServer,
  onOpenSettings,
  onSplitActiveSession,
  onEmergencyToggle,
  onReload,
}) => {
  const [openMenu, setOpenMenu] = useState<MenuKey>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const isVi = locale === 'vi';

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setOpenMenu(null);
      }
    };
    window.addEventListener('mousedown', onDocClick);
    return () => window.removeEventListener('mousedown', onDocClick);
  }, []);

  const runAction = (fn: () => void) => {
    setOpenMenu(null);
    fn();
  };

  return (
    <header className="ide-titlebar">
      {/* LEFT: App Icon + Antigravity-style Menus */}
      <div className="ide-titlebar-left" ref={menuRef}>
        <div className="ide-app-icon">
          <img
            src="/logo.png"
            alt="Iterm"
            style={{ width: 18, height: 18, borderRadius: 4, display: 'block' }}
          />
        </div>

        <div className="ide-menu-wrap">
          <button
            className={`ide-menu-btn ${openMenu === 'file' ? 'open' : ''}`}
            onClick={() => setOpenMenu(openMenu === 'file' ? null : 'file')}
          >
            {isVi ? 'Tệp' : 'File'}
          </button>
          {openMenu === 'file' && (
            <div className="ide-dropdown">
              <button className="ide-dropdown-item" onClick={() => runAction(onAddServer)}>
                <span>{isVi ? 'Thêm máy chủ mới...' : 'New Linux Server...'}</span>
              </button>
              <button className="ide-dropdown-item" onClick={() => runAction(onOpenSettings)}>
                <span>{isVi ? 'Cài đặt' : 'Settings'}</span>
                <span className="ide-shortcut">Ctrl+,</span>
              </button>
              <div className="ide-dropdown-sep" />
              <button
                className="ide-dropdown-item"
                onClick={() => runAction(() => void window.itermDesktop?.close())}
              >
                <span>{isVi ? 'Thoát ứng dụng' : 'Exit'}</span>
              </button>
            </div>
          )}
        </div>

        <div className="ide-menu-wrap">
          <button
            className={`ide-menu-btn ${openMenu === 'session' ? 'open' : ''}`}
            onClick={() => setOpenMenu(openMenu === 'session' ? null : 'session')}
          >
            Session
          </button>
          {openMenu === 'session' && (
            <div className="ide-dropdown">
              <button className="ide-dropdown-item" onClick={() => runAction(onSplitActiveSession)}>
                <span>{isVi ? 'Chia đôi khung (Split Right)' : 'Split Pane Right'}</span>
                <span className="ide-shortcut">Ctrl+\</span>
              </button>
              <button className="ide-dropdown-item" onClick={() => runAction(onReload)}>
                <span>{isVi ? 'Tải lại giao diện' : 'Reload Window'}</span>
                <span className="ide-shortcut">Ctrl+R</span>
              </button>
            </div>
          )}
        </div>

        <div className="ide-menu-wrap">
          <button
            className={`ide-menu-btn ${openMenu === 'view' ? 'open' : ''}`}
            onClick={() => setOpenMenu(openMenu === 'view' ? null : 'view')}
          >
            {isVi ? 'Hiển thị' : 'View'}
          </button>
          {openMenu === 'view' && (
            <div className="ide-dropdown">
              <button className="ide-dropdown-item" onClick={() => runAction(onToggleExplorer)}>
                <span>{isVi ? 'Ẩn/hiện Danh sách Máy chủ' : 'Toggle Server Explorer'}</span>
                <span className="ide-shortcut">Ctrl+B</span>
              </button>
              <button className="ide-dropdown-item" onClick={() => runAction(onSplitActiveSession)}>
                <span>{isVi ? 'Thêm ô chia khung' : 'Add Split Pane'}</span>
              </button>
            </div>
          )}
        </div>

        <div className="ide-menu-wrap">
          <button
            className={`ide-menu-btn ${openMenu === 'security' ? 'open' : ''}`}
            onClick={() => setOpenMenu(openMenu === 'security' ? null : 'security')}
          >
            {isVi ? 'Bảo mật' : 'Security'}
          </button>
          {openMenu === 'security' && (
            <div className="ide-dropdown">
              <button className="ide-dropdown-item" onClick={() => runAction(onEmergencyToggle)}>
                <span style={{ color: globalFrozen ? 'var(--success)' : 'var(--danger)' }}>
                  {globalFrozen
                    ? isVi
                      ? 'Gỡ đóng băng hệ thống'
                      : 'Unfreeze All Agents'
                    : isVi
                      ? 'Dừng khẩn cấp (Emergency Kill)'
                      : 'Emergency Kill / Freeze'}
                </span>
              </button>
            </div>
          )}
        </div>
      </div>

      {/* CENTER: Draggable Window Title */}
      <div className="ide-titlebar-center">{title}</div>

      {/* RIGHT: Quick Layout Controls + Native Window Buttons */}
      <div className="ide-titlebar-right">
        <button
          className={`ide-tool-btn ${explorerOpen ? 'active' : ''}`}
          onClick={onToggleExplorer}
          title={isVi ? 'Ẩn/hiện Danh sách Máy chủ (Ctrl+B)' : 'Toggle Sidebar (Ctrl+B)'}
        >
          <PanelLeft size={14} />
        </button>
        <button
          className="ide-tool-btn"
          onClick={onSplitActiveSession}
          title={isVi ? 'Chia khung trong Session (Split Right)' : 'Split Pane Right'}
        >
          <Columns2 size={14} />
        </button>

        <div className="ide-win-controls">
          <button
            className="ide-win-btn"
            onClick={() => void window.itermDesktop?.minimize()}
            title="Minimize"
          >
            <Minus size={13} />
          </button>
          <button
            className="ide-win-btn"
            onClick={() => void window.itermDesktop?.toggleMaximize()}
            title="Maximize"
          >
            <Square size={11} />
          </button>
          <button
            className="ide-win-btn close"
            onClick={() => void window.itermDesktop?.close()}
            title="Close"
          >
            <X size={13} />
          </button>
        </div>
      </div>
    </header>
  );
};
