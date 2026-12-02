import React from 'react';
import { AlertTriangle, CheckCircle2, Info, X } from 'lucide-react';

export interface ConfirmDialogState {
  title: string;
  message: string;
  confirmLabel: string;
  cancelLabel: string;
  danger?: boolean;
  onConfirm: () => void;
}

export const ConfirmDialog: React.FC<{
  state: ConfirmDialogState | null;
  onClose: () => void;
}> = ({ state, onClose }) => {
  if (!state) return null;

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" style={{ maxWidth: 420 }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <AlertTriangle size={16} color={state.danger ? 'var(--danger)' : 'var(--warning)'} />
            <span>{state.title}</span>
          </div>
          <button type="button" className="btn btn-icon" onClick={onClose}>
            <X size={14} />
          </button>
        </div>

        <div className="modal-body" style={{ fontSize: 13, color: 'var(--text-secondary)', lineHeight: 1.55 }}>
          {state.message}
        </div>

        <div className="modal-footer">
          <button type="button" className="btn" onClick={onClose}>
            {state.cancelLabel}
          </button>
          <button
            type="button"
            className={`btn ${state.danger ? 'btn-danger' : 'btn-primary'}`}
            onClick={() => {
              state.onConfirm();
              onClose();
            }}
          >
            {state.confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
};

export interface ToastItem {
  id: string;
  type: 'info' | 'success' | 'error';
  message: string;
}

export const ToastStack: React.FC<{
  toasts: ToastItem[];
  onDismiss: (id: string) => void;
}> = ({ toasts, onDismiss }) => {
  if (toasts.length === 0) return null;
  return (
    <div className="toast-stack">
      {toasts.map((toast) => (
        <div key={toast.id} className={`toast-item toast-${toast.type}`}>
          {toast.type === 'success' ? (
            <CheckCircle2 size={15} color="var(--success)" />
          ) : toast.type === 'error' ? (
            <AlertTriangle size={15} color="var(--danger)" />
          ) : (
            <Info size={15} color="var(--accent)" />
          )}
          <span style={{ flex: 1 }}>{toast.message}</span>
          <button className="tab-close-btn" onClick={() => onDismiss(toast.id)}>
            <X size={12} />
          </button>
        </div>
      ))}
    </div>
  );
};
