import { useEffect, useRef, useState } from 'react';
import { ChevronDown, Loader2 } from 'lucide-react';
import { changeLinkedPr } from '../lib/tauri';
import type { LinkedPr, PrAction } from '../lib/types';
import { useBoardStore, extractErrorMessage } from '../store/boardStore';

const labels: Record<PrAction, string> = {
  merge: 'Merge commit', squash: 'Squash and merge', rebase: 'Rebase and merge',
  close: 'Close PR', reopen: 'Reopen PR',
};

function readiness(pr: LinkedPr) {
  if (pr.state !== 'OPEN') return '';
  if (pr.mergeable === 'CONFLICTING' || pr.mergeStateStatus === 'DIRTY') return 'Conflicts';
  if (['FAILURE', 'ERROR'].includes(pr.checksState ?? '')) return 'Checks failing';
  if (pr.reviewDecision === 'CHANGES_REQUESTED') return 'Changes requested';
  if (pr.reviewDecision === 'REVIEW_REQUIRED') return 'Review required';
  if (['EXPECTED', 'PENDING'].includes(pr.checksState ?? '')) return 'Checks pending';
  switch (pr.mergeStateStatus) {
    case 'CLEAN': return 'Ready to merge';
    case 'BEHIND': return 'Behind base';
    case 'BLOCKED': return 'Blocked';
    case 'UNSTABLE': return 'Checks unstable';
    default: return pr.reviewDecision === 'APPROVED' ? 'Approved' : 'Status unknown';
  }
}

export function PullRequestActions({ issueId, pr, label, color }: {
  issueId: string; pr: LinkedPr; label: string; color: string;
}) {
  const [open, setOpen] = useState(false);
  const [action, setAction] = useState<PrAction>();
  const [busy, setBusy] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const status = readiness(pr);
  const blocked = pr.state === 'DRAFT' || ['Conflicts', 'Blocked'].includes(status);
  const actions: PrAction[] = pr.state === 'CLOSED' ? ['reopen'] : ['merge', 'squash', 'rebase', 'close'];
  useEffect(() => {
    if (!open) return;
    function outside(e: PointerEvent) {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    }
    function escape(e: KeyboardEvent) {
      if (e.key === 'Escape') { e.stopImmediatePropagation(); setOpen(false); }
    }
    window.addEventListener('pointerdown', outside);
    window.addEventListener('keydown', escape, true);
    return () => {
      window.removeEventListener('pointerdown', outside);
      window.removeEventListener('keydown', escape, true);
    };
  }, [open]);

  async function confirm() {
    if (!action || busy) return;
    setBusy(true);
    try {
      const linkedPrs = await changeLinkedPr(issueId, pr, action);
      useBoardStore.setState(({ snapshot, selectedIssueDetail: detail }) => ({
        snapshot: { ...snapshot, issues: snapshot.issues.map(i => i.id === issueId ? { ...i, linkedPrs } : i) },
        selectedIssueDetail: detail?.issue.id === issueId
          ? { ...detail, issue: { ...detail.issue, linkedPrs } } : detail,
      }));
      useBoardStore.getState().pushToast({ kind: 'success', title: 'Updated PR #' + pr.number });
      setOpen(false);
    } catch (err) {
      useBoardStore.getState().pushToast({ kind: 'error', title: 'PR update failed',
        message: extractErrorMessage(err, 'Could not update pull request') });
    } finally { setBusy(false); }
  }

  if (pr.state === 'MERGED' || !pr.repoFullName || !pr.headSha) return <span className={color}>{label}</span>;
  return <div ref={root} className="relative shrink-0 text-right">
    <button className={'inline-flex items-center gap-1 ' + color} aria-expanded={open}
      aria-label={'Actions for PR #' + pr.number} disabled={busy}
      onClick={() => { setAction(undefined); setOpen(!open); }}>
      {busy && <Loader2 size={12} className="animate-spin" />}{label}<ChevronDown size={12} />
    </button>
    {status && <div className="text-[11px]" style={{ color: status === 'Ready to merge'
      ? 'var(--status-open)' : 'var(--text-muted)' }}>{status}</div>}
    {open && <div className="absolute right-0 top-full z-20 mt-1 w-52 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] p-2 text-left shadow-xl">
      <p className="mb-1 break-words px-1 text-xs text-[var(--text-muted)]">{pr.repoFullName} #{pr.number}</p>
      {action ? <>
        <p className="p-1">{labels[action]}?</p>
        <div className="flex justify-between p-1">
          <button disabled={busy} onClick={() => setAction(undefined)}>Cancel</button>
          <button disabled={busy} className="font-semibold text-[var(--accent-hover)]" onClick={confirm}>
            {busy ? 'Updating...' : 'Confirm'}
          </button>
        </div>
      </> : actions.map(a => <button key={a} disabled={blocked && a !== 'close'}
        className="block w-full rounded px-2 py-1.5 text-left hover:bg-[var(--bg-surface-hover)] disabled:opacity-40"
        onClick={() => setAction(a)}>{labels[a]}</button>)}
    </div>}
  </div>;
}
