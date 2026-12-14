export interface ConfirmRequest {
  title: string;
  description: string;
  confirmLabel: string;
  danger?: boolean;
  onConfirm: () => Promise<void>;
}

export function ConfirmDialog({
  request,
  busy,
  onCancel,
  onAccept
}: {
  request: ConfirmRequest | null;
  busy: boolean;
  onCancel: () => void;
  onAccept: () => void;
}) {
  if (!request) return null;

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="confirm-dialog-title">
      <div className="modal-card">
        <h3 id="confirm-dialog-title">{request.title}</h3>
        <p style={{ margin: 0, fontSize: 13 }}>{request.description}</p>
        <div className="row" style={{ justifyContent: 'flex-end', marginTop: 6 }}>
          <button type="button" className="btn" onClick={onCancel} disabled={busy}>
            Cancel
          </button>
          <button
            type="button"
            className={`btn ${request.danger ? 'btn-danger' : 'btn-primary'}`}
            onClick={onAccept}
            disabled={busy}
          >
            {busy ? 'Applying…' : request.confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
