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
import { getEmptySelectedRepos } from './KanbanBoard';
import { RepoGroupCard } from './RepoGroupCard';

const externalPresses = new WeakSet<Event>();
const HOLD_MS = 500;
const HOLD_FEEDBACK_DELAY_MS = 80;
const DRAG_DISTANCE = 6;

type PointerProps = ConstructorParameters<typeof PointerSensor>[0];

// Use the same pointer-down deadline for the light spreading across the card
// and for arming the drag, even when a frame is delayed.
function showHoldProgress(card: HTMLElement, deadline: number) {
  card.dataset.holding = '';
  const layer = document.createElement('div');
  layer.className = 'issue-hold';
  layer.setAttribute('aria-hidden', 'true');
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  let frame = 0;
  const update = () => {
    const remaining = deadline - performance.now();
    if (remaining <= 0) {
      layer.remove();
      card.dataset.externalDrag = '';
      card.dataset.externalPreview = '';
      return;
    }
    if (!reduced) layer.style.setProperty('--progress', String(1 - remaining / (HOLD_MS - HOLD_FEEDBACK_DELAY_MS)));
    frame = requestAnimationFrame(update);
  };

  // Avoid flashing the effect on a click or quick board drag.
  const timer = window.setTimeout(() => {
    card.append(layer);
    update();
  }, HOLD_FEEDBACK_DELAY_MS);
  return () => {
    clearTimeout(timer);
    cancelAnimationFrame(frame);
    layer.remove();
    delete card.dataset.holding;
    delete card.dataset.externalDrag;
    delete card.dataset.externalPreview;
  };
}

// Let dnd-kit own the pointer lifecycle, including release, Escape and click suppression.
class IssuePointerSensor extends PointerSensor {
  constructor(props: PointerProps) {
    const { activeNode, event } = props;
    const card = activeNode.node.current;
    const data = activeNode.data.current;
    if (!card || !(event instanceof PointerEvent) || data?.type !== 'issue' ||
        !data.issue?.htmlUrl || !useBoardStore.getState().dragOutsideToPasteLink) {
      super({ ...props, options: { activationConstraint: { distance: DRAG_DISTANCE } } });
      return;
    }

    const deadline = event.timeStamp + HOLD_MS;
    const clear = showHoldProgress(card, deadline);
    // Keep the original card in place until the user moves. Measuring every
    // droppable on the board must not delay the ready outline.
    super({
      ...props,
      options: { activationConstraint: { distance: DRAG_DISTANCE } },
      onAbort(id) {
        // A stationary hold released without dragging must not open the issue.
        if (performance.now() >= deadline) {
          const suppress = (e: MouseEvent) => e.stopPropagation();
          card.addEventListener('click', suppress, { capture: true, once: true });
          setTimeout(() => card.removeEventListener('click', suppress, true), 100);
        }
        clear();
        props.onAbort(id);
      },
      onStart(point) {
        const ready = performance.now() >= deadline;
        clear();
        // Keep pointerup observable even when a quick drag exits the WebView.
        if (card.isConnected && event.isTrusted) {
          try { card.setPointerCapture(event.pointerId); } catch { /* Pointer already released. */ }
        }
        if (card.isConnected && ready) externalPresses.add(event);
        props.onStart(point);
      },
    });
  }
}

const EMPTY_ISSUES: Issue[] = [];

export interface WorkspaceDndContextValue {
  activeIssueId: string | null;
  activeIssue: Issue | null;
  isExternalDrag: boolean;
  isDraggingOutside: boolean;
  isOverValidExternalTarget: boolean;
  overTransferTargetId: string | null;
}

const WorkspaceDndContext = createContext<WorkspaceDndContextValue>({
  activeIssueId: null,
  activeIssue: null,
  isExternalDrag: false,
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
    clientX >= window.innerWidth ||
    clientY >= window.innerHeight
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
    repoId?: string;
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
  const pendingExternalDropRef = useRef<string | null>(null);

  const [external, setExternal] = useState(false);
  const externalRef = useRef(false);
  const sensors = useSensors(
    useSensor(IssuePointerSensor),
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
      if (!externalRef.current || evt.issueId !== activeIssueIdRef.current) return;
      isDraggingOutsideRef.current = evt.outside;
      setIsDraggingOutside(evt.outside);
      setIsOverValidExternalTarget(evt.overValidTarget);
    }).then((fn) => {
      if (cancelled) fn();
      else unlistenState = fn;
    });

    void onExternalDragCompleted((evt) => {
      const active = externalRef.current && evt.issueId === activeIssueIdRef.current;
      if (cancelled || (!active && pendingExternalDropRef.current !== evt.issueId)) return;
      pendingExternalDropRef.current = null;
      externalRef.current = false;
      setExternal(false);
      isDraggingOutsideRef.current = false;
      setIsDraggingOutside(false);
      setIsOverValidExternalTarget(false);
      setOverTransferTarget(null);

      if (active) {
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
      if (externalRef.current) void stopExternalDragWatch();
      unlistenState?.();
      unlistenCompleted?.();
    };
  }, [handleExternalDropResult]);

  useEffect(() => {
    if (!activeIssueId) {
      return;
    }

    const handlePointerMove = (event: PointerEvent) => {
      const outside = isPointOutsideViewport(event.clientX, event.clientY);
      if (external && !isTauriRuntime() && outside !== isDraggingOutsideRef.current) {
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
  }, [activeIssueId, external]);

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
        repoId: activeData.repoId ? String(activeData.repoId) : undefined,
        repoFullName: String(activeData.repoFullName),
      });
      setActiveIssueId(null);
      activeIssueIdRef.current = null;
      return;
    }

    const issueId = String(event.active.id);
    setActiveGroup(null);
    pendingExternalDropRef.current = null;
    isDraggingOutsideRef.current = false;
    setIsDraggingOutside(false);
    setIsOverValidExternalTarget(false);
    activeIssueIdRef.current = issueId;
    setActiveIssueId(issueId);

    const armed = dragOutsideToPasteLink && externalPresses.has(event.activatorEvent);
    setExternal(armed);
    externalRef.current = armed;
    if (armed && isTauriRuntime()) {
      const dragged = snapshot.issues.find((i) => i.id === issueId);
      if (dragged?.htmlUrl?.trim()) {
        void startExternalDragWatch({
          issueId: dragged.id,
          issueNumber: dragged.number,
          repoFullName: dragged.repoFullName,
          url: dragged.htmlUrl.trim(),
        }).catch(() => {
          if (!externalRef.current || activeIssueIdRef.current !== issueId) return;
          document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape' }));
          pushToast({ kind: 'error', title: 'Unable to start link drag' });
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
      if (columnId === fallbackColumnId) {
        const emptyRepos = getEmptySelectedRepos(
          snapshot,
          useBoardStore.getState().filter,
        );
        for (const repo of emptyRepos) {
          if (!grouped.has(repo.fullName)) {
            grouped.set(repo.fullName, []);
          }
        }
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
          if (latestA !== latestB) return latestB.localeCompare(latestA);
          return a[0].toLowerCase().localeCompare(b[0].toLowerCase());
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
    const armed = externalRef.current;
    externalRef.current = false;
    setExternal(false);
    const droppedOutside = isDraggingOutsideRef.current;
    const draggedIssue = snapshot.issues.find((i) => i.id === issueId) ?? null;

    activeIssueIdRef.current = null;
    isDraggingOutsideRef.current = false;
    setIsDraggingOutside(false);
    setIsOverValidExternalTarget(false);
    setActiveIssueId(null);

    if (droppedOutside) {
      if (!armed) return;
      if (isTauriRuntime()) {
        // The native completion can arrive after pointerup.
        pendingExternalDropRef.current = issueId;
      } else if (draggedIssue?.htmlUrl?.trim()) {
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

    if (armed) {
      if (isTauriRuntime()) void stopExternalDragWatch();
      return;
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
    activeIssueIdRef.current = null;
    isDraggingOutsideRef.current = false;
    setIsDraggingOutside(false);
    setIsOverValidExternalTarget(false);
    setActiveIssueId(null);
    setExternal(false);
    const armed = externalRef.current;
    externalRef.current = false;
    if (armed && isTauriRuntime()) {
      void stopExternalDragWatch();
    }
  };

  const ctxValue = useMemo<WorkspaceDndContextValue>(
    () => ({
      activeIssueId,
      activeIssue: external ? null : activeIssue,
      isExternalDrag: external,
      isDraggingOutside,
      isOverValidExternalTarget,
      overTransferTargetId: overTransferTarget?.targetId ?? null,
    }),
    [
      activeIssueId,
      external,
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
        autoScroll={!external}
        collisionDetection={external ? () => [] : workspaceCollisionDetection}
        measuring={{ droppable: { strategy: MeasuringStrategy.WhileDragging } }}
        onDragStart={handleDragStart}
        onDragMove={external ? undefined : inertia.onMove}
        onDragOver={external ? undefined : handleDragOver}
        onDragEnd={handleDragEnd}
        onDragCancel={handleDragCancel}
      >
        {children}

        {activeIssue && external && (
          <div
            data-external-drag=""
            role="status"
            aria-live="polite"
            className="pointer-events-none fixed bottom-4 left-1/2 z-50 flex -translate-x-1/2 items-center gap-2 rounded-full border border-[var(--accent-border)] bg-[var(--bg-surface-elevated)]/92 px-3 py-1.5 text-[12px] font-medium text-[var(--text-primary)] shadow-xl backdrop-blur-md"
          >
            <span className="inline-flex items-center gap-1 rounded-full bg-[var(--accent-subtle)] px-2 py-0.5 font-mono text-[11px] font-semibold text-[var(--accent-hover)]">
              <Link2 className="h-3 w-3 shrink-0" />
              #{activeIssue.number}
            </span>
            <span className="text-[var(--text-secondary)]">
              {!isDraggingOutside ? 'Drag outside Kanbit' : isOverValidExternalTarget ? 'Release to paste link' : 'Move over target window'}
            </span>
          </div>
        )}

        <DragOverlay dropAnimation={null}>
          {activeGroup ? (
            <div className="drag-preview pointer-events-none w-[332px]">
              <RepoGroupCard
                columnId={activeGroup.columnId}
                repoId={activeGroup.repoId}
                repoFullName={activeGroup.repoFullName}
                issues={activeGroupIssues}
                isOverlay
              />
            </div>
          ) : activeIssue && !isDraggingOutside ? (
            <div ref={inertia.preview} data-external-preview={external || undefined}
              className={external ? 'pointer-events-none w-full' : 'drag-preview pointer-events-none w-[332px] space-y-1.5'}>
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
