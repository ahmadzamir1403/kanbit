import { useDroppable } from '@dnd-kit/core';
import { Pin, XCircle } from 'lucide-react';

export function CloseDropZone() {
  const pin = useDroppable({ id: 'pinned-dropzone', data: { type: 'pinned-dropzone' } });
  const close = useDroppable({ id: 'close-issue-dropzone', data: { type: 'close-issue-dropzone' } });

  return (
    <div className="drop-actions grid h-[45px] shrink-0 grid-cols-2 gap-2 border-b border-[var(--border-subtle)] px-3 py-1 text-[13px] font-medium">
      <div
        ref={pin.setNodeRef}
        data-drop-active={pin.isOver || undefined}
        className={`flex items-center justify-center gap-2 rounded-md border border-dashed ${pin.isOver
          ? 'border-[var(--accent)] bg-[var(--accent-subtle)]'
          : 'border-[var(--border-strong)] text-[var(--text-secondary)]'}`}
      >
        <Pin className="h-4 w-4" /> Drop to pin
      </div>
      <div
        ref={close.setNodeRef}
        data-drop-active={close.isOver || undefined}
        className={`flex items-center justify-center gap-2 rounded-md border border-dashed ${close.isOver
          ? 'border-[var(--status-closed)] bg-[var(--status-closed)]/15'
          : 'border-[var(--border-strong)] text-[var(--text-secondary)]'}`}
      >
        <XCircle className="h-4 w-4" /> Drop to close
      </div>
    </div>
  );
}
