import { useWorkspaceClock } from '../lib/useWorkspaceClock';
import { ArrowRight, Bell } from 'lucide-react';
import { isNewIssue } from '../lib/issueReads';
import { useMemo } from 'react';
import { isIssueSnoozed, useWorkflow } from '../lib/workflow';
import type { BoardFilter, BoardSnapshot, Issue, Repository } from '../lib/types';
import { useBoardStore } from '../store/boardStore';
import { KanbanColumn } from './KanbanColumn';
import { PinnedBar } from './PinnedBar';
import { ConnectionsView } from './Workflow';
import { useWorkspaceDnd } from './WorkspaceDnd';

const EMPTY_ISSUES: Issue[] = [];

export function getEmptySelectedRepos(
  snapshot: BoardSnapshot,
  filter: BoardFilter,
  visibleRepoIds?: Set<string>,
): Repository[] {
  if (
    filter.repoIds.length === 0 &&
    snapshot.syncConfig.trackingMode === 'explicit' &&
    snapshot.syncConfig.trackedRepoIds.length === 0
  ) {
    return [];
  }
  const activeRepoIds = visibleRepoIds ?? new Set(snapshot.issues.map((i) => i.repoId));
  const searchLower = filter.search.trim().toLowerCase();
  return snapshot.repositories.filter((repo) => {
    if (!filter.showHiddenRepos && repo.isHidden) return false;
    if (filter.repoIds.length > 0 && !filter.repoIds.includes(repo.id)) return false;
    if (activeRepoIds.has(repo.id)) return false;
    if (searchLower && !repo.fullName.toLowerCase().includes(searchLower)) return false;
    return true;
  });
}

export function KanbanBoard() {
  const snapshot = useBoardStore((s) => s.snapshot);
  const filter = useBoardStore((s) => s.filter);
  const reads = useBoardStore((s) => s.issueReads);
  const markIssuesSeen = useBoardStore((s) => s.markIssuesSeen);
  const selectIssue = useBoardStore((s) => s.selectIssue);
  const privateFields = useWorkflow((s) => s.privateFields);
  const cardDisplayMode = useBoardStore((s) => s.cardDisplayMode);
  const { activeIssueId, activeIssue, isDraggingOutside } = useWorkspaceDnd();

  const dragging = activeIssue !== null && !isDraggingOutside;
  const snoozeTick = useWorkspaceClock();

  const sortedColumns = useMemo(
    () => [...snapshot.columns].sort((a, b) => a.position - b.position),
    [snapshot.columns],
  );

  const issuesByColumn = useMemo(() => {
    const map = new Map<string, Issue[]>();
    for (const col of sortedColumns) {
      map.set(col.id, []);
    }

    const fallbackColumnId = sortedColumns[0]?.id ?? null;
    for (const issue of snapshot.issues) {
      if (isIssueSnoozed(privateFields[issue.id], snoozeTick)) continue;
      const targetId =
        issue.columnId && map.has(issue.columnId) ? issue.columnId : fallbackColumnId;
      if (!targetId) continue;
      const bucket = map.get(targetId);
      if (bucket) {
        bucket.push(issue);
      }
    }

    for (const list of map.values()) {
      list.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    }

    return map;
  }, [snapshot.issues, sortedColumns, privateFields, snoozeTick]);

  const emptySelectedRepos = useMemo(() => {
    const visibleRepoIds = new Set<string>();
    for (const list of issuesByColumn.values()) {
      for (const issue of list) {
        visibleRepoIds.add(issue.repoId);
      }
    }
    return getEmptySelectedRepos(snapshot, filter, visibleRepoIds);
  }, [snapshot, filter, issuesByColumn]);

  const newIssues = useMemo(
    () => Array.from(issuesByColumn.values()).flat()
      .filter((issue) => isNewIssue(reads, issue))
      .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt)),
    [issuesByColumn, reads],
  );
  const latest = newIssues[0];

  return (
    <>
      <div className="relative flex min-w-0 flex-1 flex-col overflow-hidden bg-[var(--bg-canvas)]"
        onClick={e => {
          if ((e.target as HTMLElement).closest('button, a, input, select, textarea, [role="button"], [data-issue-id], header, aside')) return;
          const board = useBoardStore.getState();
          if (board.isHiddenDrawerOpen) board.closeHiddenDrawer();
          if (board.isClosedDrawerOpen) board.closeClosedDrawer();
          if (board.isSnoozedDrawerOpen) board.closeSnoozedDrawer();
        }}>
        {latest && (
          <section
            key={latest.id}
            aria-label="New issues"
            aria-live="polite"
            className="issue-alert flex shrink-0 items-center gap-3 border-b border-emerald-400/30 bg-emerald-400/10 px-4 py-2 text-[13px]"
          >
            <button
              type="button"
              onClick={() => void selectIssue(latest.id)}
              title={`${latest.repoFullName} #${latest.number} - ${latest.title}`}
              className="flex min-w-0 flex-1 items-center gap-2 text-left text-emerald-300 hover:text-emerald-200"
            >
              <Bell className="h-4 w-4 shrink-0" />
              <span className="shrink-0 font-semibold">
                {newIssues.length} new {newIssues.length === 1 ? 'issue' : 'issues'}
              </span>
              <span className="truncate text-[var(--text-primary)]">
                {latest.repoFullName.split('/').at(-1)} #{latest.number} &middot; {latest.title}
              </span>
              <ArrowRight className="h-4 w-4 shrink-0" />
            </button>
            <button
              type="button"
              onClick={() => markIssuesSeen(newIssues)}
              className="shrink-0 text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            >
              {newIssues.length === 1 ? 'Mark seen' : 'Mark all seen'}
            </button>
          </section>
        )}
        <PinnedBar />
        <ConnectionsView dragging={dragging} />

        <div data-board-scroll className="min-h-0 flex-1 overflow-x-auto overflow-y-hidden px-3 py-3 sm:px-4 sm:py-3.5">
          <div className="board-columns flex h-full min-w-full gap-3.5">
            {sortedColumns.map((column, index) => (
              <KanbanColumn
                key={column.id}
                column={column}
                issues={issuesByColumn.get(column.id) ?? EMPTY_ISSUES}
                emptyRepos={index === 0 ? emptySelectedRepos : undefined}
                cardDisplayMode={cardDisplayMode}
                activeIssueId={activeIssueId}
              />
            ))}
          </div>
        </div>

      </div>

    </>
  );
}
