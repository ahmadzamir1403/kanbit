import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  MeasuringStrategy,
  PointerSensor,
  closestCenter,
  closestCorners,
  pointerWithin,
  useSensor,
  useSensors,
  type CollisionDetection,
  type DragEndEvent,
  type DragMoveEvent,
  type DragOverEvent,
  type DragStartEvent,
} from '@dnd-kit/core';
import { arrayMove } from '@dnd-kit/sortable';
import { ArrowRightLeft, Link2 } from 'lucide-react';
import {
  isTauriRuntime,
  onExternalDragCompleted,
  onExternalDragState,
  startExternalDragWatch,
  stopExternalDragWatch,
} from '../lib/tauri';
import type { ExternalDragCompletedEvent, Issue } from '../lib/types';
import { isIssueSnoozed, useWorkflow } from '../lib/workflow';
import { useBoardStore } from '../store/boardStore';
import { IssueRow } from './IssueRow';
import { RepoGroupCard } from './RepoGroupCard';

const EMPTY_ISSUES: Issue[] = [];

export interface WorkspaceDndContextValue {
  activeIssueId: string | null;
  activeIssue: Issue | null;
  isDraggingOutside: boolean;
  isOverValidExternalTarget: boolean;
  overTransferTargetId: string | null;
}

const WorkspaceDndContext = createContext<WorkspaceDndContextValue>({
  activeIssueId: null,
  activeIssue: null,
  isDraggingOutside: false,
  isOverValidExternalTarget: false,
  overTransferTargetId: null,
});

export function useWorkspaceDnd(): WorkspaceDndContextValue {
  return useContext(WorkspaceDndContext);
}

export function getSidebarRepoDropId(repoId: string): string {
  return `sidebar-repo::${repoId}`;
}

const workspaceCollisionDetection: CollisionDetection = (args) => {
  const activeType = args.active.data.current?.type;
  if (activeType === 'repo-group') {
    const activeColumnId = args.active.data.current?.columnId;
    const sameColumnGroups = args.droppableContainers.filter(
      (container) =>
        container.data.current?.type === 'repo-group' &&
        container.data.current?.columnId === activeColumnId,
    );
    return closestCenter({
      ...args,
      droppableContainers: sameColumnGroups,
    });
  }

  const draggedRepoId = (args.active.data.current?.issue as Issue | undefined)?.repoId ?? null;

  // 1. Direct pointer hits on special dropzones (pin / close) take highest priority.
  const specialTargets = args.droppableContainers.filter(
    (c) => c.id === 'pinned-dropzone' || c.id === 'close-issue-dropzone',
  );
  const specialHits = pointerWithin({ ...args, droppableContainers: specialTargets });
  if (specialHits.length > 0) {
    return specialHits;
  }

  // 2. Direct pointer hits on a different repository in the sidebar or on a repo group header.
  if (draggedRepoId) {
    const sidebarRepoTargets = args.droppableContainers.filter(
      (c) =>
        c.data.current?.type === 'sidebar-repo' &&
        c.data.current?.repoId !== draggedRepoId,
    );
    const sidebarHits = pointerWithin({ ...args, droppableContainers: sidebarRepoTargets });
    if (sidebarHits.length > 0) {
      return sidebarHits;
    }

    const otherRepoGroupTargets = args.droppableContainers.filter(
      (c) =>
        c.data.current?.type === 'repo-group' &&
        Boolean(c.data.current?.repoId) &&
        c.data.current?.repoId !== draggedRepoId,
    );
    const groupHits = pointerWithin({ ...args, droppableContainers: otherRepoGroupTargets });
    if (groupHits.length > 0) {
      return groupHits;
    }
  }

  // 3. Otherwise fall back to column targets so status moves work smoothly anywhere in a column.
  const columnTargets = args.droppableContainers.filter(
    (container) =>
      container.data.current?.type !== 'repo-group' &&
      container.data.current?.type !== 'sidebar-repo',
  );
  const filteredArgs = { ...args, droppableContainers: columnTargets };
  const pointerCollisions = pointerWithin(filteredArgs);
  if (pointerCollisions.length > 0) {
    return pointerCollisions;
  }
  return closestCorners(filteredArgs);
};

function isPointOutsideViewport(clientX: number, clientY: number): boolean {
  return (
    clientX < 0 ||
    clientY < 0 ||
    clientX > window.innerWidth ||
    clientY > window.innerHeight
  );
}

// Apply the spring only to the preview. Dnd-kit still measures the original
// card and uses the pointer for transfers, pinning and status changes.
function useIssueInertia() {
  const preview = useRef<HTMLDivElement>(null);
  const move = useMemo(() => {
    let frame = 0;
    let previousTime = 0;
    let lastX = 0, lastY = 0;
    let x = 0, y = 0, vx = 0, vy = 0;

    const reset = () => {
      cancelAnimationFrame(frame);
      frame = lastX = lastY = x = y = vx = vy = 0;
      preview.current?.style.removeProperty('transform');
    };

    const tick = (time: number) => {
      const node = preview.current;
      if (!node) return reset();
      const dt = Math.min(0.032, Math.max(0, time - previousTime) / 1000);
      previousTime = time;
      // Small integration steps keep the spring stable on slower displays.
      for (let left = dt; left > 0; left -= 0.005) {
        const step = Math.min(left, 0.005);
        vx -= (900 * x + 38 * vx) * step;
        vy -= (900 * y + 38 * vy) * step;
        x += vx * step;
        y += vy * step;
      }
      if (Math.hypot(x, y, vx / 30, vy / 30) < 0.05) {
        frame = x = y = vx = vy = 0;
        node.style.removeProperty('transform');
        return;
      }
      node.style.transform = `translate3d(${x}px, ${y}px, 0) rotate(${-x * 0.21}deg)`;
      frame = requestAnimationFrame(tick);
    };

    const onMove = ({ activatorEvent, delta }: DragMoveEvent) => {
      if (!preview.current || !(activatorEvent instanceof PointerEvent)) return;
      if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
      x = Math.max(-20, Math.min(20, x - (delta.x - lastX) * 0.45));
      y = Math.max(-14, Math.min(14, y - (delta.y - lastY) * 0.45));
      lastX = delta.x;
      lastY = delta.y;
      if (!frame) {
        previousTime = performance.now();
        frame = requestAnimationFrame(tick);
      }
    };
    return { onMove, reset };
  }, []);

  useEffect(() => move.reset, [move]);
  return { preview, ...move };
}

export function WorkspaceDndProvider({ children }: { children: ReactNode }) {
  const snapshot = useBoardStore((s) => s.snapshot);
  const cardDisplayMode = useBoardStore((s) => s.cardDisplayMode);
  const dragOutsideToPasteLink = useBoardStore((s) => s.dragOutsideToPasteLink);
  const repoGroupOrder = useBoardStore((s) => s.repoGroupOrder);
  const reorderRepoGroup = useBoardStore((s) => s.reorderRepoGroup);
  const moveIssue = useBoardStore((s) => s.moveIssue);
  const pinIssue = useBoardStore((s) => s.pinIssue);
  const requestCloseIssue = useBoardStore((s) => s.requestCloseIssue);
  const pushToast = useBoardStore((s) => s.pushToast);
  const privateFields = useWorkflow((s) => s.privateFields);

  const inertia = useIssueInertia();
  const [activeIssueId, setActiveIssueId] = useState<string | null>(null);
  const [activeGroup, setActiveGroup] = useState<{
    columnId: string;
    repoFullName: string;
  } | null>(null);
  const [overTransferTarget, setOverTransferTarget] = useState<{
    targetId: string;
    repoId: string;
    repoFullName: string;
  } | null>(null);
  const [isDraggingOutside, setIsDraggingOutside] = useState(false);
  const [isOverValidExternalTarget, setIsOverValidExternalTarget] = useState(false);

  const isDraggingOutsideRef = useRef(false);
  const activeIssueIdRef = useRef<string | null>(null);
  const handledExternalDropRef = useRef<string | null>(null);

  const sensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: {
        distance: 6,
      },
    }),
    useSensor(KeyboardSensor),
  );

  const handleExternalDropResult = useCallback(
    async (evt: ExternalDragCompletedEvent) => {
      if (evt.pasted) {
        pushToast({
          kind: 'success',
          title: `Pasted #${evt.issueNumber} link`,
          message: evt.repoFullName,
          durationMs: 2200,
        });
        return;
      }

      if (evt.reason === 'desktop_or_self') {
        return;
      }

      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        try {
          await navigator.clipboard.writeText(`${evt.url.trimEnd()} `);
          pushToast({
            kind: 'info',
            title: `Copied #${evt.issueNumber} link`,
            message:
              evt.reason === 'unfocused'
                ? 'Target window could not be focused (may be running as Administrator).'
                : evt.url,
            durationMs: 3200,
          });
        } catch {
          // Clipboard unavailable
        }
      }
    },
    [pushToast],
  );

  useEffect(() => {
    if (!isTauriRuntime()) return;

    let cancelled = false;
    let unlistenState: (() => void) | null = null;
    let unlistenCompleted: (() => void) | null = null;

    void onExternalDragState((evt) => {
      if (cancelled) return;
      if (activeIssueIdRef.current && evt.issueId !== activeIssueIdRef.current) return;
      isDraggingOutsideRef.current = evt.outside;
      setIsDraggingOutside(evt.outside);
      setIsOverValidExternalTarget(evt.overValidTarget);
    }).then((fn) => {
      if (cancelled) fn();
      else unlistenState = fn;
    });

    void onExternalDragCompleted((evt) => {
      if (cancelled) return;
      handledExternalDropRef.current = evt.issueId;
      window.setTimeout(() => {
        if (handledExternalDropRef.current === evt.issueId) {
          handledExternalDropRef.current = null;
        }
      }, 400);

      isDraggingOutsideRef.current = false;
      setIsDraggingOutside(false);
      setIsOverValidExternalTarget(false);
      setOverTransferTarget(null);

      if (activeIssueIdRef.current !== null) {
        activeIssueIdRef.current = null;
        setActiveIssueId(null);
        document.dispatchEvent(
          new KeyboardEvent('keydown', {
            key: 'Escape',
            code: 'Escape',
            bubbles: false,
            cancelable: true,
          }),
        );
      }

      void handleExternalDropResult(evt);
    }).then((fn) => {
      if (cancelled) fn();
      else unlistenCompleted = fn;
    });

    return () => {
      cancelled = true;
      unlistenState?.();
      unlistenCompleted?.();
    };
  }, [handleExternalDropResult]);

  useEffect(() => {
    if (isTauriRuntime() || !activeIssueId || !dragOutsideToPasteLink) {
      if (!activeIssueId) {
        isDraggingOutsideRef.current = false;
        setIsDraggingOutside(false);
        setIsOverValidExternalTarget(false);
      }
      return;
    }

    const handlePointerMove = (event: PointerEvent) => {
      const outside = isPointOutsideViewport(event.clientX, event.clientY);
      if (outside !== isDraggingOutsideRef.current) {
        isDraggingOutsideRef.current = outside;
        setIsDraggingOutside(outside);
        setIsOverValidExternalTarget(outside);
      }
    };

    const handlePointerUpCapture = (event: PointerEvent) => {
      isDraggingOutsideRef.current = isPointOutsideViewport(event.clientX, event.clientY);
    };

    window.addEventListener('pointermove', handlePointerMove, { passive: true });
    window.addEventListener('pointerup', handlePointerUpCapture, { capture: true, passive: true });
    return () => {
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUpCapture, { capture: true });
    };
  }, [activeIssueId, dragOutsideToPasteLink]);

  const sortedColumns = useMemo(
    () => [...snapshot.columns].sort((a, b) => a.position - b.position),
    [snapshot.columns],
  );

  const activeIssue = useMemo(
    () => (activeIssueId ? snapshot.issues.find((i) => i.id === activeIssueId) ?? null : null),
    [activeIssueId, snapshot.issues],
  );

  const activeGroupIssues = useMemo(() => {
    if (!activeGroup) return EMPTY_ISSUES;
    const now = Date.now();
    const fallbackColumnId = sortedColumns[0]?.id ?? null;
    const validCols = new Set(sortedColumns.map((c) => c.id));
    return snapshot.issues.filter((i) => {
      if (isIssueSnoozed(privateFields[i.id], now)) return false;
      const col = i.columnId && validCols.has(i.columnId) ? i.columnId : fallbackColumnId;
      return col === activeGroup.columnId && i.repoFullName === activeGroup.repoFullName;
    });
  }, [activeGroup, snapshot.issues, sortedColumns, privateFields]);

  const handleDragStart = (event: DragStartEvent) => {
    inertia.reset();
    const activeData = event.active.data.current;
    setOverTransferTarget(null);
    if (activeData?.type === 'repo-group') {
      setActiveGroup({
        columnId: String(activeData.columnId),
        repoFullName: String(activeData.repoFullName),
      });
      setActiveIssueId(null);
      activeIssueIdRef.current = null;
      return;
    }

    const issueId = String(event.active.id);
    setActiveGroup(null);
    handledExternalDropRef.current = null;
    isDraggingOutsideRef.current = false;
    setIsDraggingOutside(false);
    setIsOverValidExternalTarget(false);
    activeIssueIdRef.current = issueId;
    setActiveIssueId(issueId);

    if (dragOutsideToPasteLink && isTauriRuntime()) {
      const dragged = snapshot.issues.find((i) => i.id === issueId);
      if (dragged?.htmlUrl?.trim()) {
        void startExternalDragWatch({
          issueId: dragged.id,
          issueNumber: dragged.number,
          repoFullName: dragged.repoFullName,
          url: dragged.htmlUrl.trim(),
        });
      }
    }
  };

  const handleDragOver = (event: DragOverEvent) => {
    const activeData = event.active.data.current;
    if (activeData?.type !== 'issue' || !event.over) {
      if (overTransferTarget !== null) setOverTransferTarget(null);
      return;
    }
    const draggedIssue = activeData.issue as Issue | undefined;
    const overData = event.over.data.current;
    const overType = overData?.type;
    const overRepoId = overData?.repoId ? String(overData.repoId) : null;
    const overRepoName = overData?.repoFullName ? String(overData.repoFullName) : null;

    if (
      draggedIssue &&
      overRepoId &&
      overRepoName &&
      overRepoId !== draggedIssue.repoId &&
      (overType === 'sidebar-repo' || overType === 'repo-group')
    ) {
      const targetId = String(event.over.id);
      if (overTransferTarget?.targetId !== targetId) {
        setOverTransferTarget({ targetId, repoId: overRepoId, repoFullName: overRepoName });
      }
    } else if (overTransferTarget !== null) {
      setOverTransferTarget(null);
    }
  };

  const handleDragEnd = (event: DragEndEvent) => {
    inertia.reset();
    const activeData = event.active.data.current;
    setOverTransferTarget(null);

    if (activeData?.type === 'repo-group') {
      setActiveGroup(null);
      const overData = event.over?.data.current;
      if (
        !overData ||
        overData.type !== 'repo-group' ||
        overData.columnId !== activeData.columnId
      ) {
        return;
      }

      const columnId = String(activeData.columnId);
      const fromRepo = String(activeData.repoFullName);
      const toRepo = String(overData.repoFullName);
      if (fromRepo === toRepo) return;

      const fallbackColumnId = sortedColumns[0]?.id ?? null;
      const validCols = new Set(sortedColumns.map((c) => c.id));
      const now = Date.now();
      const grouped = new Map<string, Issue[]>();
      for (const issue of snapshot.issues) {
        if (isIssueSnoozed(privateFields[issue.id], now)) continue;
        const targetCol =
          issue.columnId && validCols.has(issue.columnId) ? issue.columnId : fallbackColumnId;
        if (targetCol !== columnId) continue;
        const list = grouped.get(issue.repoFullName) ?? [];
        list.push(issue);
        grouped.set(issue.repoFullName, list);
      }

      const existingOrder = repoGroupOrder[columnId];
      const orderIndex = new Map<string, number>();
      if (existingOrder) {
        existingOrder.forEach((repo, idx) => orderIndex.set(repo, idx));
      }

      const currentRepos = Array.from(grouped.entries())
        .sort((a, b) => {
          const idxA = orderIndex.get(a[0]);
          const idxB = orderIndex.get(b[0]);
          if (idxA !== undefined && idxB !== undefined) return idxA - idxB;
          if (idxA !== undefined) return -1;
          if (idxB !== undefined) return 1;
          const latestA = a[1].reduce(
            (max, item) => (item.updatedAt > max ? item.updatedAt : max),
            '',
          );
          const latestB = b[1].reduce(
            (max, item) => (item.updatedAt > max ? item.updatedAt : max),
            '',
          );
          return latestB.localeCompare(latestA);
        })
        .map(([repo]) => repo);

      const oldIndex = currentRepos.indexOf(fromRepo);
      const newIndex = currentRepos.indexOf(toRepo);
      if (oldIndex !== -1 && newIndex !== -1 && oldIndex !== newIndex) {
        reorderRepoGroup(columnId, arrayMove(currentRepos, oldIndex, newIndex));
      }
      return;
    }

    const issueId = String(event.active.id);
    const alreadyHandledExternally = handledExternalDropRef.current === issueId;
    const droppedOutside = dragOutsideToPasteLink && isDraggingOutsideRef.current;
    const draggedIssue = snapshot.issues.find((i) => i.id === issueId) ?? null;

    activeIssueIdRef.current = null;
    isDraggingOutsideRef.current = false;
    setIsDraggingOutside(false);
    setIsOverValidExternalTarget(false);
    setActiveIssueId(null);

    if (alreadyHandledExternally) {
      return;
    }

    if (droppedOutside) {
      if (!isTauriRuntime() && draggedIssue?.htmlUrl?.trim()) {
        void handleExternalDropResult({
          issueId: draggedIssue.id,
          issueNumber: draggedIssue.number,
          repoFullName: draggedIssue.repoFullName,
          url: draggedIssue.htmlUrl.trim(),
          pasted: false,
          reason: 'browser_preview',
        });
      }
      return;
    }

    if (isTauriRuntime()) {
      void stopExternalDragWatch();
    }

    if (!event.over) return;

    const overId = String(event.over.id);
    const overData = event.over.data.current;

    if (overId === 'pinned-dropzone') {
      void pinIssue(issueId);
      return;
    }

    if (overId === 'close-issue-dropzone') {
      requestCloseIssue(issueId);
      return;
    }

    // Drag-to-transfer onto another repository (sidebar repo or board repo-group header).
    if (
      draggedIssue &&
      (overData?.type === 'sidebar-repo' || overData?.type === 'repo-group') &&
      overData.repoId &&
      String(overData.repoId) !== draggedIssue.repoId
    ) {
      useWorkflow.getState().openTransfer(issueId, String(overData.repoId));
      return;
    }

    const isColumnTarget = sortedColumns.some((col) => col.id === overId);
    if (isColumnTarget) {
      void moveIssue(issueId, overId);
    }
  };

  const handleDragCancel = () => {
    inertia.reset();
    setActiveGroup(null);
    setOverTransferTarget(null);
    const wasExternalHandled =
      activeIssueIdRef.current !== null &&
      handledExternalDropRef.current === activeIssueIdRef.current;
    activeIssueIdRef.current = null;
    isDraggingOutsideRef.current = false;
    setIsDraggingOutside(false);
    setIsOverValidExternalTarget(false);
    setActiveIssueId(null);
    if (isTauriRuntime() && !wasExternalHandled) {
      void stopExternalDragWatch();
    }
  };

  const ctxValue = useMemo<WorkspaceDndContextValue>(
    () => ({
      activeIssueId,
      activeIssue,
      isDraggingOutside,
      isOverValidExternalTarget,
      overTransferTargetId: overTransferTarget?.targetId ?? null,
    }),
    [
      activeIssueId,
      activeIssue,
      isDraggingOutside,
      isOverValidExternalTarget,
      overTransferTarget?.targetId,
    ],
  );

  return (
    <WorkspaceDndContext.Provider value={ctxValue}>
      <DndContext
        sensors={sensors}
        collisionDetection={workspaceCollisionDetection}
        measuring={{ droppable: { strategy: MeasuringStrategy.WhileDragging } }}
        onDragStart={handleDragStart}
        onDragMove={inertia.onMove}
        onDragOver={handleDragOver}
        onDragEnd={handleDragEnd}
        onDragCancel={handleDragCancel}
      >
        {children}

        {activeIssue && isDraggingOutside && (
          <div
            role="status"
            aria-live="polite"
            className="pointer-events-none fixed bottom-4 left-1/2 z-50 flex -translate-x-1/2 items-center gap-2 rounded-full border border-[var(--accent-border)] bg-[var(--bg-surface-elevated)]/92 px-3 py-1.5 text-[12px] font-medium text-[var(--text-primary)] shadow-xl backdrop-blur-md"
          >
            <span className="inline-flex items-center gap-1 rounded-full bg-[var(--accent-subtle)] px-2 py-0.5 font-mono text-[11px] font-semibold text-[var(--accent-hover)]">
              <Link2 className="h-3 w-3 shrink-0" />
              #{activeIssue.number}
            </span>
            <span className="text-[var(--text-secondary)]">
              {isOverValidExternalTarget ? 'Release to paste link' : 'Move over target window'}
            </span>
          </div>
        )}

        <DragOverlay dropAnimation={null}>
          {activeGroup ? (
            <div className="drag-preview pointer-events-none w-[332px]">
              <RepoGroupCard
                columnId={activeGroup.columnId}
                repoFullName={activeGroup.repoFullName}
                issues={activeGroupIssues}
                isOverlay
              />
            </div>
          ) : activeIssue && !isDraggingOutside ? (
            <div ref={inertia.preview} className="drag-preview pointer-events-none w-[332px] space-y-1.5">
              {overTransferTarget && (
                <div className="inline-flex items-center gap-1.5 rounded-full border border-[var(--accent)] bg-[var(--bg-sidebar)] px-2.5 py-1 text-[12px] font-medium text-[var(--text-primary)] shadow-xl">
                  <ArrowRightLeft className="h-3.5 w-3.5 shrink-0 text-[var(--accent-hover)]" />
                  <span className="truncate">
                    Transfer to <strong className="text-[var(--accent-hover)]">{overTransferTarget.repoFullName}</strong>
                  </span>
                </div>
              )}
              <IssueRow issue={activeIssue} mode={cardDisplayMode} isOverlay />
            </div>
          ) : null}
        </DragOverlay>
      </DndContext>
    </WorkspaceDndContext.Provider>
  );
}
