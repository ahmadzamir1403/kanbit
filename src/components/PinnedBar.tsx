import { Pin, X } from 'lucide-react';
import { useBoardStore } from '../store/boardStore';

export function PinnedBar() {
  const snapshot = useBoardStore((s) => s.snapshot);
  const selectedIssueId = useBoardStore((s) => s.selectedIssueId);
  const selectIssue = useBoardStore((s) => s.selectIssue);
  const unpinIssue = useBoardStore((s) => s.unpinIssue);

  const pinnedIssues = snapshot.pinnedIssueIds
    .map((id) => snapshot.issues.find((issue) => issue.id === id))
    .filter((issue): issue is NonNullable<typeof issue> => Boolean(issue));

  if (!pinnedIssues.length) return null;

  return (
    <section aria-label="Pinned issues" className="shrink-0 border-b border-[var(--border-subtle)] bg-[var(--bg-sidebar)] px-4 py-2">
      <div className="flex min-w-0 items-center gap-2">
        <Pin className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
        <div className="flex min-w-0 items-center gap-1.5 overflow-x-auto">
          {pinnedIssues.map((issue) => {
            const isSelected = selectedIssueId === issue.id;
            const repoShort = issue.repoFullName.split('/')[1] ?? issue.repoFullName;

            return (
              <div
                key={issue.id}
                className={[
                  'group inline-flex shrink-0 max-w-[min(300px,calc(100vw-48px))] items-center rounded-md border text-[13px] ui-transition-colors',
                  isSelected
                    ? 'border-[var(--accent-border)] bg-[var(--accent-subtle)] text-[var(--text-primary)]'
                    : 'border-[var(--border-default)] bg-[var(--bg-surface-elevated)] text-[var(--text-primary)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-surface-hover)]',
                ].join(' ')}
              >
                <button
                  type="button"
                  onClick={() => void selectIssue(issue.id)}
                  className="flex min-w-0 items-center gap-1.5 px-2.5 py-1 text-left focus:outline-none"
                  title={`${issue.repoFullName} #${issue.number}: ${issue.title}`}
                >
                  <span className="font-mono text-[13px] text-[var(--text-muted)] shrink-0">
                    #{issue.number}
                  </span>
                  <span className="truncate font-medium text-[var(--text-primary)]">
                    {issue.title}
                  </span>
                  <span className="hidden shrink-0 text-[13px] text-[var(--text-muted)] sm:inline">
                    {repoShort}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => void unpinIssue(issue.id)}
                  aria-label={`Unpin issue #${issue.number}`}
                  className="mr-1 flex h-5 w-5 shrink-0 items-center justify-center rounded text-[var(--text-muted)] hover:bg-[var(--bg-surface-active)] hover:text-[var(--text-primary)] ui-transition-colors"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}
