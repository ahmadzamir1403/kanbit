import { useEffect, useMemo, useState } from 'react';
import { isIssueSnoozed, useWorkflow } from '../lib/workflow';
import type { Issue } from '../lib/types';
import { useBoardStore } from '../store/boardStore';
import { CloseDropZone } from './CloseDropZone';
import { CloseIssueModal } from './CloseIssueModal';
import { ClosedIssuesDrawer } from './ClosedIssuesDrawer';
import { HiddenIssuesDrawer } from './HiddenIssuesDrawer';
import { KanbanColumn } from './KanbanColumn';
import { PinnedBar } from './PinnedBar';
import { QuickFilterBar } from './QuickFilterBar';
import { ConnectionsView, SnoozedIssuesDrawer } from './Workflow';
import { useWorkspaceDnd } from './WorkspaceDnd';

const EMPTY_ISSUES: Issue[] = [];

export function KanbanBoard() {
  const snapshot = useBoardStore((s) => s.snapshot);
  const privateFields = useWorkflow((s) => s.privateFields);
  const cardDisplayMode = useBoardStore((s) => s.cardDisplayMode);
  const { activeIssueId, activeIssue, isDraggingOutside } = useWorkspaceDnd();

  const [snoozeTick, setSnoozeTick] = useState(() => Date.now());

  // Re-evaluate snoozed cards every 30s so expired snoozes automatically return to the board.
  useEffect(() => {
    const id = window.setInterval(() => setSnoozeTick(Date.now()), 30_000);
    return () => window.clearInterval(id);
  }, []);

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

  return (
    <>
      <div className="relative flex min-w-0 flex-1 flex-col overflow-hidden bg-[var(--bg-canvas)]">
        <PinnedBar />
        <QuickFilterBar />
        <ConnectionsView />

        <div className="min-h-0 flex-1 overflow-x-auto overflow-y-hidden px-3 py-3 sm:px-4 sm:py-3.5">
          <div className="flex h-full min-w-full gap-3.5">
            {sortedColumns.map((column) => (
              <KanbanColumn
                key={column.id}
                column={column}
                issues={issuesByColumn.get(column.id) ?? EMPTY_ISSUES}
                cardDisplayMode={cardDisplayMode}
                activeIssueId={activeIssueId}
              />
            ))}
            <CloseDropZone isDragging={activeIssue !== null && !isDraggingOutside} />
          </div>
        </div>

        <ClosedIssuesDrawer />
        <HiddenIssuesDrawer />
        <SnoozedIssuesDrawer />
      </div>

      <CloseIssueModal />
    </>
  );
}
