import { ErrorBoundary } from './components/ErrorBoundary';
import { CloseIssueModal } from './components/CloseIssueModal';
import { ClosedIssuesDrawer } from './components/ClosedIssuesDrawer';
import { HiddenIssuesDrawer } from './components/HiddenIssuesDrawer';
import { IdleScreensaver } from './components/IdleScreensaver';
import { SidebarPeek } from './components/SidebarPeek';
import { useDockSummary } from './lib/useDockSummary';
import { useTodayItems } from './lib/useTodayItems';
import { TodayView, WorkflowRuntime, SnoozedIssuesDrawer } from './components/Workflow';
import { Suspense, lazy, useRef, useCallback, useEffect, useState } from 'react';
import { CommandPalette } from './components/CommandPalette';
import { CreateIssueModal } from './components/CreateIssueModal';
import { IssueInspector } from './components/IssueInspector';
import { KanbanBoard } from './components/KanbanBoard';
import { SettingsModal } from './components/SettingsModal';
import { Sidebar } from './components/Sidebar';
import { ToastStack } from './components/ToastStack';
import { TopBar } from './components/TopBar';
import { UpdateNotice } from './components/UpdateNotice';
import { WorkspaceDndProvider } from './components/WorkspaceDnd';
import { resolveBackgroundUrl } from './lib/appearance';
import { isTauriRuntime, openExternalUrl, setMinimizeToTopEnabled } from './lib/tauri';
import { disposeBoardListeners, useBoardStore } from './store/boardStore';

const ShowcaseView = lazy(() =>
  import('./stageshow/ShowcaseView').then((m) => ({ default: m.ShowcaseView })),
);

export function App() {
  const minimizeToTopEdge = useBoardStore(s => s.minimizeToTopEdge);
  useEffect(() => {
    void setMinimizeToTopEnabled(minimizeToTopEdge).catch(console.error);
  }, [minimizeToTopEdge]);

  const creating = useBoardStore(s => s.isCreateModalOpen);
  const settings = useBoardStore(s => s.isSettingsModalOpen);
  const today = useTodayItems();
  useDockSummary(today, minimizeToTopEdge);
  const activeView = useBoardStore((s) => s.activeView);
  const appearance = useBoardStore((s) => s.appearance);
  const customBackgroundUrl = useBoardStore((s) => s.customBackgroundUrl);
  const init = useBoardStore((s) => s.init);
  const setActiveView = useBoardStore((s) => s.setActiveView);
  const isCommandPaletteOpen = useBoardStore((s) => s.isCommandPaletteOpen);
  const openCommandPalette = useBoardStore((s) => s.openCommandPalette);
  const closeCommandPalette = useBoardStore((s) => s.closeCommandPalette);
  const isSidebarOpen = useBoardStore((s) => s.isSidebarOpen);
  const toggleSidebar = useBoardStore((s) => s.toggleSidebar);
  const inspecting = useBoardStore((s) => Boolean(s.selectedIssueId));
  const sidebarWidth = useBoardStore((s) => s.sidebarWidth);
  const setSidebarWidth = useBoardStore((s) => s.setSidebarWidth);

  const [viewportWidth, setViewportWidth] = useState(() => window.innerWidth);
  const [overlayOpen, setOverlayOpen] = useState(false);
  // Keep space for two working columns when an issue is docked.
  const isCompactViewport = viewportWidth < (inspecting ? 1550 : 1100);
  const [isResizingSidebar, setIsResizingSidebar] = useState(false);


  const resolvedBgUrl = activeView === 'today'
    ? resolveBackgroundUrl(appearance.backgroundPreset, customBackgroundUrl)
    : null;

  useEffect(() => {
    void init();
    return disposeBoardListeners;
  }, [init]);

  useEffect(() => {
    const resize = () => setViewportWidth(window.innerWidth);
    window.addEventListener('resize', resize);
    return () => window.removeEventListener('resize', resize);
  }, []);

  useEffect(() => {
    setOverlayOpen(false);
  }, [isCompactViewport, activeView]);

  useEffect(() => {
    if (!overlayOpen) return;
    const close = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        setOverlayOpen(false);
      }
    };
    window.addEventListener('keydown', close, true);
    return () => window.removeEventListener('keydown', close, true);
  }, [overlayOpen]);

  const endResize = useRef<() => void>(() => {});
  useEffect(() => () => endResize.current(), []);
  const handleSidebarResizeStart = useCallback(
    (event: React.MouseEvent<HTMLDivElement>) => {
      event.preventDefault();
      const startX = event.clientX;
      const startWidth = sidebarWidth;
      setIsResizingSidebar(true);
      const prevCursor = document.body.style.cursor;
      const prevSelect = document.body.style.userSelect;
      document.body.style.cursor = 'col-resize';
      document.body.style.userSelect = 'none';

      const handleMouseMove = (moveEvent: MouseEvent) => {
        setSidebarWidth(startWidth + (moveEvent.clientX - startX));
      };

      const handleMouseUp = () => {
        endResize.current = () => {};
        setIsResizingSidebar(false);
        document.body.style.cursor = prevCursor;
        document.body.style.userSelect = prevSelect;
        window.removeEventListener('mousemove', handleMouseMove);
        window.removeEventListener('mouseup', handleMouseUp);
      };

      endResize.current = handleMouseUp;
      window.addEventListener('mousemove', handleMouseMove);
      window.addEventListener('mouseup', handleMouseUp);
    },
    [sidebarWidth, setSidebarWidth],
  );

  useEffect(() => {
    document.documentElement.dataset.theme = appearance.theme;
    document.documentElement.dataset.hasBg = resolvedBgUrl ? 'true' : 'false';
  }, [appearance.theme, resolvedBgUrl]);

  useEffect(() => {
    if (!isTauriRuntime()) return;

    const handleExternalLinkClick = (event: MouseEvent) => {
      if (event.defaultPrevented) return;
      const target =
        event.target instanceof Element ? event.target.closest('a[href]') : null;
      if (!(target instanceof HTMLAnchorElement)) return;
      if (target.target !== '_blank') return;
      const href = target.href;
      if (href.startsWith('https://') || href.startsWith('http://')) {
        event.preventDefault();
        void openExternalUrl(href);
      }
    };

    document.addEventListener('click', handleExternalLinkClick);
    return () => document.removeEventListener('click', handleExternalLinkClick);
  }, []);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        if (activeView !== 'workspace') {
          setActiveView('workspace');
          openCommandPalette();
          return;
        }
        if (isCommandPaletteOpen) {
          closeCommandPalette();
        } else {
          openCommandPalette();
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [
    activeView,
    isCommandPaletteOpen,
    openCommandPalette,
    closeCommandPalette,
    setActiveView,
  ]);

  if (activeView === 'showcase') {
    return (
      <Suspense
        fallback={
          <div className="flex h-screen w-screen items-center justify-center bg-[var(--bg-canvas)] text-[14px] text-[var(--text-secondary)]">
            Loading interactive showcase...
          </div>
        }
      >
        <ErrorBoundary><ShowcaseView onOpenWorkspace={() => setActiveView('workspace')} /></ErrorBoundary>
      </Suspense>
    );
  }

  return (
    <div className="relative flex h-screen w-screen overflow-hidden bg-[var(--bg-canvas)] text-[var(--text-primary)]">
      {resolvedBgUrl && (
        <div aria-hidden="true" className="pointer-events-none fixed inset-0 z-0 overflow-hidden">
          <div
            className="absolute inset-0 bg-cover bg-center bg-no-repeat"
            style={{
              backgroundImage: `url("${resolvedBgUrl}")`,
              filter:
                appearance.backgroundBlur > 0
                  ? `blur(${appearance.backgroundBlur}px)`
                  : undefined,
              transform: appearance.backgroundBlur > 0 ? 'scale(1.04)' : undefined,
            }}
          />
          <div
            className="absolute inset-0"
            style={{
              backgroundColor: 'var(--bg-scrim)',
              opacity: appearance.backgroundDim / 100,
            }}
          />
        </div>
      )}

      {appearance.theme === 'cyberpunk' && (
        <div
          aria-hidden="true"
          className="cyberpunk-ambient-overlay pointer-events-none fixed inset-0 z-0"
        />
      )}

      <WorkspaceDndProvider>
        <IdleScreensaver />
        {(isCompactViewport ? !overlayOpen : !isSidebarOpen) && (
          <SidebarPeek todayCount={today.attentionItems.length} />
        )}
        <div className="relative z-10 flex h-full w-full min-w-0 overflow-hidden">
        {!isCompactViewport && isSidebarOpen && (
          <div className="relative flex h-full shrink-0">
            <Sidebar todayCount={today.attentionItems.length} />
            <div
              role="separator"
              aria-orientation="vertical"
              aria-label="Resize sidebar"
              tabIndex={0}
              onMouseDown={handleSidebarResizeStart}
              onDoubleClick={() => setSidebarWidth(200)}
              onKeyDown={(e) => {
                if (e.key === 'ArrowLeft') {
                  e.preventDefault();
                  setSidebarWidth(sidebarWidth - 16);
                } else if (e.key === 'ArrowRight') {
                  e.preventDefault();
                  setSidebarWidth(sidebarWidth + 16);
                }
              }}
              title="Drag to resize sidebar (double-click to reset)"
              className={[
                'absolute top-0 right-0 z-20 h-full w-1 cursor-col-resize ui-transition-colors focus:outline-none',
                isResizingSidebar
                  ? 'bg-[var(--accent)]'
                  : 'bg-transparent hover:bg-[var(--accent-border)] focus:bg-[var(--accent-border)]',
              ].join(' ')}
            />
          </div>
        )}

        {isCompactViewport && overlayOpen && (
          <>
            <div
              aria-hidden="true"
              onClick={() => setOverlayOpen(false)}
              className="fixed inset-0 z-30 bg-black/55"
            />
            <div className="sidebar-overlay fixed inset-y-0 left-0 z-40 flex h-full shadow-2xl">
              <Sidebar
                todayCount={today.attentionItems.length}
                isOverlay
                onCloseOverlay={() => setOverlayOpen(false)}
              />
            </div>
          </>
        )}

        <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
          <TopBar
            isSidebarOpen={isCompactViewport ? overlayOpen : isSidebarOpen}
            toggleSidebar={isCompactViewport ? () => setOverlayOpen((open) => !open) : toggleSidebar}
          />

            <main className="relative flex min-h-0 flex-1 overflow-hidden">
              {activeView === 'today' ? <TodayView {...today} /> : <KanbanBoard />}
              <ClosedIssuesDrawer />
              <HiddenIssuesDrawer />
              <SnoozedIssuesDrawer />
              <ErrorBoundary><IssueInspector /></ErrorBoundary>
            </main>
          </div>
        </div>
      </WorkspaceDndProvider>

      <CloseIssueModal />
      {creating && <CreateIssueModal />}
      {settings && <SettingsModal />}
      {isCommandPaletteOpen && <CommandPalette />}
      <ToastStack />
      <UpdateNotice />
      <WorkflowRuntime />
    </div>
  );
}

export default App;
