import { defaultRangeExtractor, useVirtualizer } from '@tanstack/react-virtual';
import { memo, useCallback, useMemo, useRef } from 'react';
import { useDroppable } from '@dnd-kit/core';
import { SortableContext, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { Plus } from 'lucide-react';
import type { BoardColumn, CardDisplayMode, Issue, Repository } from '../lib/types';
import { useBoardStore } from '../store/boardStore';
import { IssueRow } from './IssueRow';
import { RepoGroupCard, getRepoGroupDragId } from './RepoGroupCard';

export interface KanbanColumnProps {
  column: BoardColumn;
  issues: Issue[];
  emptyRepos?: Repository[];
  cardDisplayMode: CardDisplayMode;
  activeIssueId?: string | null;
}

function getColumnIndicatorColor(name: string): string {
  const normalized = name.trim().toLowerCase();
  if (normalized.includes('progress') || normalized.includes('doing')) {
    return 'var(--accent)';
  }
  if (normalized.includes('review')) {
    return 'var(--status-warning)';
  }
  if (normalized.includes('done') || normalized.includes('complete')) {
    return 'var(--status-open)';
  }
  return 'var(--text-muted)';
}

export const KanbanColumn = memo(function KanbanColumn({
  column,
  issues,
  emptyRepos = [],
  cardDisplayMode,
  activeIssueId = null,
}: KanbanColumnProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const collapsed = useBoardStore(s => s.collapsedRepos);
  const openCreateModal = useBoardStore((s) => s.openCreateModal);
  const customGroupOrder = useBoardStore((s) => s.repoGroupOrder[column.id]);

  const { isOver, setNodeRef } = useDroppable({
    id: column.id,
    data: { type: 'column', column },
  });

  const repoGroups = useMemo(() => {
    const grouped = new Map<string, { repoId: string; issues: Issue[] }>();
    for (const issue of issues) {
      const existing = grouped.get(issue.repoFullName);
      if (existing) {
        existing.issues.push(issue);
      } else {
        grouped.set(issue.repoFullName, { repoId: issue.repoId, issues: [issue] });
      }
    }
    for (const repo of emptyRepos) {
      if (!grouped.has(repo.fullName)) {
        grouped.set(repo.fullName, { repoId: repo.id, issues: [] });
      }
    }

    const orderIndex = new Map<string, number>();
    if (customGroupOrder) {
      customGroupOrder.forEach((repo, idx) => orderIndex.set(repo, idx));
    }

    return Array.from(grouped.entries()).sort((a, b) => {
      const idxA = orderIndex.get(a[0]);
      const idxB = orderIndex.get(b[0]);
      if (idxA !== undefined && idxB !== undefined) {
        return idxA - idxB;
      }
      if (idxA !== undefined) return -1;
      if (idxB !== undefined) return 1;

      const latestA = a[1].issues.reduce(
        (max, item) => (item.updatedAt > max ? item.updatedAt : max),
        '',
      );
      const latestB = b[1].issues.reduce(
        (max, item) => (item.updatedAt > max ? item.updatedAt : max),
        '',
      );
      if (latestA !== latestB) return latestB.localeCompare(latestA);
      return a[0].toLowerCase().localeCompare(b[0].toLowerCase());
    });
  }, [issues, emptyRepos, customGroupOrder]);

  const sortableGroupIds = useMemo(
    () => repoGroups.map(([repoFullName]) => getRepoGroupDragId(column.id, repoFullName)),
    [column.id, repoGroups],
  );

  const rows = useMemo(() => {
    if (cardDisplayMode === 'flat') {
      const issueRows = issues.map((issue) => ({
        key: issue.id,
        issue: issue as Issue | null,
        repoId: issue.repoId,
        repo: '',
        group: [] as Issue[],
        isLastInGroup: true,
        isCollapsedHeader: false,
      }));
      const emptyRepoRows = repoGroups
        .filter(([, entry]) => entry.issues.length === 0)
        .map(([repo, entry]) => ({
          key: `empty:${entry.repoId}`,
          issue: null as Issue | null,
          repoId: entry.repoId,
          repo,
          group: [] as Issue[],
          isLastInGroup: true,
          isCollapsedHeader: true,
        }));
      return [...issueRows, ...emptyRepoRows];
    }
    return repoGroups.flatMap(([repo, entry]) => {
      const group = entry.issues;
      const isEmptyRepo = group.length === 0;
      const isCollapsed = isEmptyRepo || Boolean(collapsed[`${column.id}::${repo}`]);
      return [
        {
          key: isEmptyRepo ? `empty:${entry.repoId}` : `header:${repo}`,
          issue: null as Issue | null,
          repoId: entry.repoId,
          repo,
          group,
          isLastInGroup: isCollapsed,
          isCollapsedHeader: isCollapsed,
        },
        ...(isCollapsed
          ? []
          : group.map((issue, idx) => ({
              key: issue.id,
              issue,
              repoId: entry.repoId,
              repo,
              group,
              isLastInGroup: idx === group.length - 1,
              isCollapsedHeader: false,
            }))),
      ];
    });
  }, [issues, repoGroups, cardDisplayMode, collapsed, column.id]);

  const orderedIds = useMemo(
    () => rows.flatMap((r) => (r.issue ? [r.issue.id] : [])),
    [rows],
  );

  const activeRowIndex = useMemo(
    () => (activeIssueId ? rows.findIndex((r) => r.issue?.id === activeIssueId) : -1),
    [rows, activeIssueId],
  );

  const rangeExtractor = useCallback(
    (range: Parameters<typeof defaultRangeExtractor>[0]) => {
      const indices = defaultRangeExtractor(range);
      if (activeRowIndex >= 0 && !indices.includes(activeRowIndex)) {
        return [...indices, activeRowIndex].sort((a, b) => a - b);
      }
      return indices;
    },
    [activeRowIndex],
  );

  const virtual = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: (index) =>
      rows[index]?.issue ? (cardDisplayMode === 'flat' ? 168 : 116) : 48,
    getItemKey: (index) => rows[index].key,
    overscan: 5,
    rangeExtractor,
  });
  const indicatorColor = getColumnIndicatorColor(column.name);

  return (
    <section
      ref={setNodeRef}
      data-empty={issues.length === 0 || undefined}
      data-drop-active={isOver || undefined}
      aria-label={`${column.name} column`}
      className={[
        'workspace-glass flex h-full flex-col rounded-lg border ui-transition-colors',
        rows.length || isOver
          ? 'min-w-[380px] max-w-[460px] flex-[3_0_380px]'
          : 'min-w-[180px] max-w-[200px] flex-[1_0_180px]',
        isOver
          ? 'border-[var(--accent-border)] bg-[var(--accent-subtle)]'
          : 'border-[var(--border-subtle)] bg-[var(--bg-sidebar)]',
      ].join(' ')}
    >
      {/* Column Header */}
      <header className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-3.5 py-2.5">
        <div className="flex min-w-0 items-center gap-2">
          <span
            className="h-2.5 w-2.5 shrink-0 rounded-full"
            style={{ backgroundColor: indicatorColor }}
            aria-hidden="true"
          />
          <h2 className="truncate text-[14px] font-semibold tracking-[-0.01em] text-[var(--text-primary)]">
            {column.name}
          </h2>
          <span className="tabular-nums text-[13px] font-medium text-[var(--text-muted)]">
            {issues.length}
          </span>
        </div>

        <button
          type="button"
          onClick={() => openCreateModal(column.id)}
          aria-label={`Add issue to ${column.name}`}
          title={`Create issue in ${column.name}`}
          className="flex h-6 w-6 items-center justify-center rounded text-[var(--text-muted)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)] ui-transition-colors"
        >
          <Plus className="h-4 w-4" />
        </button>
      </header>

      {/* Column Cards Body */}
      <div ref={scrollRef} data-column-scroll className="min-h-0 flex-1 overflow-y-auto p-3">
        {rows.length === 0 ? (
          <div
            className={[
              'flex h-28 items-center justify-center rounded-md border border-dashed px-4 text-center text-[13px] ui-transition-colors',
              isOver
                ? 'border-[var(--accent-border)] text-[var(--text-primary)]'
                : 'border-[var(--border-default)] text-[var(--text-muted)]',
            ].join(' ')}
          >
            {isOver ? `Drop to move into ${column.name}` : 'No issues'}
          </div>
        ) : (
          <SortableContext items={sortableGroupIds} strategy={verticalListSortingStrategy}>
            <div style={{ height: virtual.getTotalSize(), position: 'relative' }}>
              {virtual.getVirtualItems().map((row) => {
                const item = rows[row.index];
                if (!item) return null;
                const isGroupedIssue = cardDisplayMode === 'grouped' && item.issue !== null;
                const bottomGap =
                  cardDisplayMode === 'flat'
                    ? 8
                    : item.isLastInGroup
                      ? 10
                      : 0;
                return (
                  <div
                    key={row.key}
                    data-index={row.index}
                    ref={virtual.measureElement}
                    style={{
                      position: 'absolute',
                      top: row.start,
                      left: 0,
                      width: '100%',
                      paddingBottom: bottomGap,
                    }}
                  >
                    {item.issue ? (
                      isGroupedIssue ? (
                        <div
                          className={[
                            'overflow-hidden border-x border-t border-[var(--border-default)] bg-[var(--bg-surface)]',
                            item.isLastInGroup
                              ? 'rounded-b-lg border-b'
                              : 'border-t-[var(--border-subtle)]',
                          ].join(' ')}
                        >
                          <IssueRow
                            issue={item.issue}
                            mode={cardDisplayMode}
                            orderedIds={orderedIds}
                          />
                        </div>
                      ) : (
                        <IssueRow
                          issue={item.issue}
                          mode={cardDisplayMode}
                          orderedIds={orderedIds}
                        />
                      )
                    ) : (
                      <RepoGroupCard
                        headerOnly
                        columnId={column.id}
                        repoId={item.repoId}
                        repoFullName={item.repo}
                        issues={item.group}
                      />
                    )}
                  </div>
                );
              })}
            </div>
          </SortableContext>
        )}
      </div>
    </section>
  );
});
