import { isNewIssue } from '../lib/issueReads';
import { memo, useMemo } from 'react';
import { useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import {
  ArrowRightLeft,
  ChevronDown,
  ChevronRight,
  GripVertical,
  MessageSquare,
  Plus,
} from 'lucide-react';
import type { Issue } from '../lib/types';
import { useBoardStore } from '../store/boardStore';
import { IssueRow } from './IssueRow';
import { useWorkspaceDnd } from './WorkspaceDnd';

export function getRepoGroupDragId(columnId: string, repoFullName: string): string {
  return `group::${columnId}::${repoFullName}`;
}

export interface RepoGroupCardProps {
  columnId: string;
  repoId?: string;
  repoFullName: string;
  issues: Issue[];
  isOverlay?: boolean;
  headerOnly?: boolean;
}

function formatRelativeTime(iso: string): string {
  const diffMs = Date.now() - new Date(iso).getTime();
  if (Number.isNaN(diffMs) || diffMs < 0) return 'now';
  const mins = Math.floor(diffMs / 60_000);
  if (mins < 1) return 'now';
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return `${Math.floor(hrs / 24)}d ago`;
}

export const RepoGroupCard = memo(function RepoGroupCard({
  columnId,
  repoId: explicitRepoId,
  repoFullName,
  issues,
  isOverlay = false,
  headerOnly = false,
}: RepoGroupCardProps) {
  const collapseKey = `${columnId}::${repoFullName}`;
  const dragId = getRepoGroupDragId(columnId, repoFullName);
  const repoId = explicitRepoId || issues[0]?.repoId || '';
  const isEmpty = issues.length === 0;
  const isCollapsed = useBoardStore((s) => Boolean(s.collapsedRepos[collapseKey]));
  const toggleRepoCardCollapsed = useBoardStore((s) => s.toggleRepoCardCollapsed);
  const openCreateModal = useBoardStore((s) => s.openCreateModal);
  const { overTransferTargetId } = useWorkspaceDnd();
  const isTransferDropTarget = !isOverlay && overTransferTargetId === dragId;

  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: dragId,
    data: {
      type: 'repo-group',
      columnId,
      repoId,
      repoFullName,
      issueCount: issues.length,
    },
    disabled: isOverlay,
  });

  const style = isOverlay
    ? undefined
    : {
        transform: CSS.Transform.toString(transform),
        transition,
      };

  const latestUpdatedAt = useMemo(() => {
    let latest = issues[0]?.updatedAt ?? '';
    for (const issue of issues) {
      if (issue.updatedAt > latest) {
        latest = issue.updatedAt;
      }
    }
    return latest;
  }, [issues]);

  const reads = useBoardStore((s) => s.issueReads);
  const newIssueCount = useMemo(
    () => issues.filter((issue) => isNewIssue(reads, issue)).length,
    [issues, reads],
  );

  const newCommentsInGroup = useMemo(
    () => issues.reduce((sum, issue) => sum + (issue.newCommentsCount ?? 0), 0),
    [issues],
  );

  const [owner, repoName] = repoFullName.includes('/')
    ? repoFullName.split('/', 2)
    : ['', repoFullName];

  return (
    <section
      ref={setNodeRef}
      style={style}
      data-empty-repo-id={isEmpty && repoId ? repoId : undefined}
      aria-label={`${repoFullName} issues`}
      className={[
        'overflow-hidden border bg-[var(--bg-surface)] ui-transition-colors',
        headerOnly && !isCollapsed && !isEmpty && !isOverlay
          ? 'rounded-t-lg border-b-0'
          : 'rounded-lg',
        isOverlay
          ? 'border-[var(--accent-border)] shadow-2xl'
          : isTransferDropTarget
            ? 'border-[var(--accent)] ring-1 ring-[var(--accent)]/60'
            : 'border-[var(--border-default)]',
        isDragging && !isOverlay ? 'opacity-40' : 'opacity-100',
      ].join(' ')}
    >
      <div
        className={[
          'group/header flex w-full items-center justify-between gap-2.5 px-3.5 py-2.5 text-left ui-transition-colors',
          isTransferDropTarget
            ? 'bg-[var(--accent-subtle)]'
            : 'bg-[var(--bg-surface-elevated)] hover:bg-[var(--bg-surface-hover)]',
          isOverlay ? 'cursor-grabbing' : '',
        ].join(' ')}
      >
        <div className="flex min-w-0 flex-1 items-center gap-2 text-[13px]">
          <button
            type="button"
            {...attributes}
            {...listeners}
            aria-label={`Reorder ${repoFullName} group`}
            title="Drag to reorder group"
            className={[
              'flex h-5 w-5 shrink-0 items-center justify-center rounded text-[var(--text-muted)] hover:bg-[var(--bg-surface-active)] hover:text-[var(--text-primary)] ui-transition-colors',
              isOverlay ? 'cursor-grabbing opacity-100' : 'cursor-grab opacity-55 group-hover/header:opacity-100',
            ].join(' ')}
          >
            <GripVertical className="h-3.5 w-3.5" />
          </button>

          {isEmpty ? (
            <div className="flex min-w-0 flex-1 items-center gap-2 text-left">
              <span title={repoFullName} className="flex min-w-0 leading-normal">
                {owner && <span className="truncate text-[var(--text-muted)]">{owner}/</span>}
                <span className="shrink-0 max-w-full truncate font-medium text-[var(--text-primary)]">{repoName}</span>
              </span>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => {
                if (!isOverlay) toggleRepoCardCollapsed(collapseKey);
              }}
              aria-expanded={!isCollapsed}
              className="flex min-w-0 flex-1 items-center gap-2 text-left"
            >
              {isCollapsed ? (
                <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
              ) : (
                <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
              )}
              <span title={repoFullName} className="flex min-w-0 leading-normal">
                {owner && <span className="truncate text-[var(--text-muted)]">{owner}/</span>}
                <span className="shrink-0 max-w-full truncate font-medium text-[var(--text-primary)]">{repoName}</span>
              </span>
            </button>
          )}
        </div>

        {isEmpty ? (
          <div className="flex shrink-0 items-center gap-2 text-[13px] text-[var(--text-muted)]">
            {isTransferDropTarget ? (
              <span className="inline-flex items-center gap-1 rounded-full border border-[var(--accent)] bg-[var(--bg-sidebar)] px-2 py-0.5 text-[11px] font-semibold text-[var(--accent-hover)]">
                <ArrowRightLeft className="h-3 w-3 shrink-0" />
                <span>Drop to transfer</span>
              </span>
            ) : (
              <>
                <span className="tabular-nums font-medium text-[var(--text-muted)]">0</span>
                <button
                  type="button"
                  onClick={() => {
                    if (!isOverlay) openCreateModal(columnId, repoId || null);
                  }}
                  aria-label={`Add issue in ${repoFullName}`}
                  title={`Create issue in ${repoFullName}`}
                  className="flex h-6 w-6 items-center justify-center rounded text-[var(--text-muted)] hover:bg-[var(--bg-surface-active)] hover:text-[var(--text-primary)] ui-transition-colors"
                >
                  <Plus className="h-3.5 w-3.5" />
                </button>
              </>
            )}
          </div>
        ) : (
          <button
            type="button"
            onClick={() => {
              if (!isOverlay) toggleRepoCardCollapsed(collapseKey);
            }}
            tabIndex={-1}
            className="flex shrink-0 items-center gap-2.5 text-[13px] text-[var(--text-muted)]"
          >
            {isTransferDropTarget ? (
              <span className="inline-flex items-center gap-1 rounded-full border border-[var(--accent)] bg-[var(--bg-sidebar)] px-2 py-0.5 text-[11px] font-semibold text-[var(--accent-hover)]">
                <ArrowRightLeft className="h-3 w-3 shrink-0" />
                <span>Drop to transfer</span>
              </span>
            ) : (
              <>
                {newIssueCount > 0 && (
                  <span className="new-issue-badge">{newIssueCount} new</span>
                )}
                {newCommentsInGroup > 0 && (
                  <span
                    className="inline-flex items-center gap-1 rounded-full border border-[var(--accent-border)] bg-[var(--accent-subtle)] px-1.5 py-0.5 text-[11.5px] font-medium text-[var(--accent-hover)]"
                    title={`${newCommentsInGroup} new ${newCommentsInGroup === 1 ? 'comment' : 'comments'} in ${repoFullName}`}
                  >
                    <MessageSquare className="h-3 w-3 shrink-0" />
                    <span className="tabular-nums">+{newCommentsInGroup}</span>
                  </span>
                )}
                {!newIssueCount && latestUpdatedAt && (
                  <span className="tabular-nums">{formatRelativeTime(latestUpdatedAt)}</span>
                )}
                <span className="tabular-nums font-medium text-[var(--text-secondary)]">
                  {issues.length}
                </span>
              </>
            )}
          </button>
        )}
      </div>

      {!isEmpty && !isCollapsed && !isOverlay && !headerOnly && (
        <div className="divide-y divide-[var(--border-subtle)] border-t border-[var(--border-subtle)]">
          {issues.map((issue) => (
            <IssueRow key={issue.id} issue={issue} mode="grouped" />
          ))}
        </div>
      )}
    </section>
  );
});
