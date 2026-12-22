import { useEffect, useRef, useState } from 'react';
import { ChevronDown, GitMerge, GitPullRequestClosed, Loader2, RotateCcw } from 'lucide-react';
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

const tones = {
  ready: 'var(--status-open)', pending: 'var(--status-warning)',
  blocked: 'var(--status-closed)', muted: 'var(--text-muted)',
};

export function getPrReadiness(pr: LinkedPr) {
  const text = readiness(pr);
  const tone = ['Ready to merge', 'Approved'].includes(text) ? 'ready'
    : ['Conflicts', 'Checks failing', 'Changes requested', 'Blocked'].includes(text) ? 'blocked'
    : !text || text === 'Status unknown' ? 'muted' : 'pending';
  return { text, tone } as const;
}

export function PrReadinessBadge({ pr }: { pr: LinkedPr }) {
  const { text, tone } = getPrReadiness(pr);
  if (!text) return null;
  return <span className="ml-6 mt-1 inline-flex items-center gap-1.5 rounded px-1.5 py-0.5 text-[11px] font-medium"
    style={{ color: tones[tone], background: 'color-mix(in srgb, currentColor 9%, transparent)' }}>
    <span className="size-1.5 rounded-full bg-current" />{text}
  </span>;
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
    root.current?.querySelector<HTMLElement>('[role=menuitem]:enabled')?.focus({ preventScroll: true });
    function outside(e: PointerEvent) {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    }
    function escape(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        e.stopImmediatePropagation();
        setOpen(false);
        root.current?.querySelector<HTMLButtonElement>('[aria-haspopup]')?.focus();
      }
      if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) {
        const items = Array.from(root.current?.querySelectorAll<HTMLElement>('[role=menuitem]:enabled') ?? []);
        if (!items.length) return;
        e.preventDefault();
        const index = items.indexOf(document.activeElement as HTMLElement);
        const next = e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1
          : (index + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
        items[next].focus();
      }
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

  const pill = 'inline-flex h-7 shrink-0 items-center gap-1.5 rounded-full border border-current/30 bg-current/10 px-2.5 text-xs font-medium ' + color;
  const content = <>
    {busy ? <Loader2 size={12} className="animate-spin" /> : <span className="size-1.5 rounded-full bg-current" />}
    {label}
  </>;
  if (pr.state === 'MERGED' || !pr.repoFullName || !pr.headSha) {
    return <span className={pill}>{content}</span>;
  }
  return <div ref={root} className="relative shrink-0">
    <button className={pill + ' hover:bg-current/20 aria-expanded:bg-current/20 ui-transition-colors'}
      aria-haspopup="menu" aria-expanded={open} aria-label={'Actions for PR #' + pr.number} disabled={busy}
      onClick={() => { setAction(undefined); setOpen(!open); }}>
      {content}
      <ChevronDown aria-hidden="true" size={17} className="border-l border-current/25 pl-1" />
    </button>
    {open && <div role={action ? 'group' : 'menu'} aria-label="Pull request actions" className="absolute right-0 top-full z-20 mt-1.5 w-56 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface-elevated)] p-1.5 text-left shadow-2xl backdrop-blur-xl">
      <p className="mb-1 break-words border-b border-[var(--border-subtle)] px-2 py-1.5 text-xs text-[var(--text-muted)]">{pr.repoFullName} #{pr.number}</p>
      {action ? <>
        <p className="px-2 py-1.5 font-medium">{labels[action]}?</p>
        <div className="flex justify-end gap-2 p-1">
          <button disabled={busy} className="rounded-md border border-[var(--border-default)] px-3 py-1 hover:bg-[var(--bg-surface-hover)]"
            onClick={() => setAction(undefined)}>Cancel</button>
          <button disabled={busy} className="rounded-md px-3 py-1 font-semibold text-[#090d12] hover:brightness-110"
            style={{ background: action === 'close' ? 'var(--status-closed)' : 'var(--accent-hover)' }} onClick={confirm}>
            {busy ? 'Updating...' : 'Confirm'}
          </button>
        </div>
      </> : actions.map(a => {
        const Icon = a === 'close' ? GitPullRequestClosed : a === 'reopen' ? RotateCcw : GitMerge;
        return <div key={a} className={a === 'close' ? 'mt-1 border-t border-[var(--border-subtle)] pt-1' : ''}>
          <button disabled={blocked && a !== 'close'}
            className={'flex w-full items-center gap-2 rounded-md px-2 py-1.5 disabled:opacity-40 ' +
              (a === 'close' ? 'text-[var(--status-closed)] hover:bg-current/10' : 'hover:bg-[var(--bg-surface-hover)]')}
            role="menuitem" onClick={() => setAction(a)}><Icon aria-hidden="true" size={14} />{labels[a]}</button>
        </div>;
      })}
    </div>}
  </div>;
}
