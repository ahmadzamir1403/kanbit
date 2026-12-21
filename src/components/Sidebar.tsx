import { useMemo } from 'react';
import { useDroppable } from '@dnd-kit/core';
import {
  AlarmClock,
  AlertTriangle,
  Archive,
  ArrowRightLeft,
  AtSign,
  ChevronDown,
  ChevronRight,
  CircleDot,
  Eye,
  EyeOff,
  FolderGit2,
  GitBranch,
  LayoutGrid,
  Play,
  Search,
  Sun,
  UserCheck,
  X,
} from 'lucide-react';
import type { QuickView, Repository, ViewCounts } from '../lib/types';
import { isIssueSnoozed, todayReasons, useWorkflow } from '../lib/workflow';
import { useBoardStore } from '../store/boardStore';
import { getSidebarRepoDropId, useWorkspaceDnd } from './WorkspaceDnd';

const QUICK_VIEWS: Array<{
  id: QuickView;
  countKey: keyof ViewCounts;
  label: string;
  icon: typeof LayoutGrid;
}> = [
  { id: 'board', countKey: 'board', label: 'Board', icon: LayoutGrid },
  { id: 'my_issues', countKey: 'myIssues', label: 'My issues', icon: CircleDot },
  { id: 'assigned', countKey: 'assigned', label: 'Assigned', icon: UserCheck },
  { id: 'mentions', countKey: 'mentions', label: 'Mentions', icon: AtSign },
];

interface SidebarProps {
  isOverlay?: boolean;
  onCloseOverlay?: () => void;
}

interface SidebarRepoItemProps {
  repo: Repository;
  isFiltered: boolean;
  repoSyncError: string | null;
  isRepoSyncFailed: boolean;
  onToggleFilter: (repoId: string) => void;
  onToggleHidden: (repoId: string) => void;
}

function SidebarRepoItem({
  repo,
  isFiltered,
  repoSyncError,
  isRepoSyncFailed,
  onToggleFilter,
  onToggleHidden,
}: SidebarRepoItemProps) {
  const { activeIssue, overTransferTargetId } = useWorkspaceDnd();
  const dropId = getSidebarRepoDropId(repo.id);
  const canAcceptTransfer = activeIssue !== null && activeIssue.repoId !== repo.id;
  const isTransferOver = canAcceptTransfer && overTransferTargetId === dropId;

  const { setNodeRef } = useDroppable({
    id: dropId,
    data: {
      type: 'sidebar-repo',
      repoId: repo.id,
      repoFullName: repo.fullName,
    },
  });

  return (
    <li
      ref={setNodeRef}
      data-sidebar-repo-id={repo.id}
      className={[
        'group flex items-center gap-1 rounded-md ui-transition-colors',
        isTransferOver ? 'ring-1 ring-[var(--accent)] bg-[var(--accent-subtle)]' : '',
      ].join(' ')}
    >
      <button
        type="button"
        onClick={() => onToggleFilter(repo.id)}
        className={[
          'flex min-w-0 flex-1 items-center justify-between rounded-md px-2 py-1.5 text-[13px] ui-transition-colors',
          isTransferOver
            ? 'font-medium text-[var(--text-primary)]'
            : isFiltered
              ? 'bg-[var(--accent-subtle)] font-medium text-[var(--text-primary)]'
              : repo.isHidden
                ? 'text-[var(--text-muted)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-secondary)]'
                : 'text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]',
        ].join(' ')}
        title={
          isTransferOver
            ? `Drop to transfer #${activeIssue?.number} to ${repo.fullName}`
            : isRepoSyncFailed
              ? `${repo.fullName} — Sync failed: ${repoSyncError ?? 'Unknown error'}`
              : `Filter by ${repo.fullName}`
        }
      >
        <span className="flex min-w-0 items-center gap-2">
          {isTransferOver ? (
            <ArrowRightLeft className="h-3.5 w-3.5 shrink-0 text-[var(--accent-hover)]" />
          ) : isRepoSyncFailed ? (
            <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-[var(--status-warning)]" />
          ) : (
            <FolderGit2
              className={[
                'h-3.5 w-3.5 shrink-0',
                isFiltered ? 'text-[var(--accent-hover)]' : 'text-[var(--text-muted)]',
              ].join(' ')}
            />
          )}
          <span className="truncate">{repo.name}</span>
        </span>
        {isTransferOver ? (
          <span className="shrink-0 pl-2 text-[11px] font-semibold text-[var(--accent-hover)]">
            Transfer
          </span>
        ) : (
          <span className="tabular-nums pl-2 text-[13px] text-[var(--text-muted)]">
            {repo.openIssueCount}
          </span>
        )}
      </button>

      <button
        type="button"
        onClick={() => onToggleHidden(repo.id)}
        aria-label={repo.isHidden ? `Unhide ${repo.fullName}` : `Mute ${repo.fullName}`}
        title={repo.isHidden ? `Restore ${repo.name} to board` : `Mute ${repo.name}`}
        className="flex h-6 w-6 shrink-0 items-center justify-center rounded text-[var(--text-muted)] opacity-0 hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)] focus:opacity-100 group-hover:opacity-100 ui-transition-colors"
      >
        {repo.isHidden ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
      </button>
    </li>
  );
}

export function Sidebar({ isOverlay = false, onCloseOverlay }: SidebarProps = {}) {
  const snapshot = useBoardStore((s) => s.snapshot);
  const auth = useBoardStore((s) => s.auth);
  const filter = useBoardStore((s) => s.filter);
  const isDemoMode = useBoardStore((s) => s.isDemoMode);
  const sidebarWidth = useBoardStore((s) => s.sidebarWidth);
  const setSidebarOpen = useBoardStore((s) => s.setSidebarOpen);
  const setFilter = useBoardStore((s) => s.setFilter);
  const toggleRepoFilter = useBoardStore((s) => s.toggleRepoFilter);
  const toggleRepoHidden = useBoardStore((s) => s.toggleRepoHidden);
  const openCommandPalette = useBoardStore((s) => s.openCommandPalette);
  const openSettingsModal = useBoardStore((s) => s.openSettingsModal);
  const activeView = useBoardStore((s) => s.activeView);
  const setActiveView = useBoardStore((s) => s.setActiveView);
  const isClosedDrawerOpen = useBoardStore((s) => s.isClosedDrawerOpen);
  const openClosedDrawer = useBoardStore((s) => s.openClosedDrawer);
  const isHiddenDrawerOpen = useBoardStore((s) => s.isHiddenDrawerOpen);
  const openHiddenDrawer = useBoardStore((s) => s.openHiddenDrawer);
  const isSnoozedDrawerOpen = useBoardStore((s) => s.isSnoozedDrawerOpen);
  const openSnoozedDrawer = useBoardStore((s) => s.openSnoozedDrawer);
  const collapsedOrgs = useBoardStore((s) => s.collapsedOrgs);
  const toggleOrgCollapsed = useBoardStore((s) => s.toggleOrgCollapsed);
  const repoSyncProgress = useBoardStore((s) => s.repoSyncProgress);
  const hiddenIssueCount = snapshot.hiddenIssueCount ?? 0;

  const privateFields = useWorkflow((s) => s.privateFields);
  const contexts = useWorkflow((s) => s.contexts);

  const snoozedCount = useMemo(() => {
    const now = Date.now();
    return Object.values(privateFields).filter((f) => isIssueSnoozed(f, now)).length;
  }, [privateFields]);

  const todayCount = useMemo(() => {
    const now = Date.now();
    const colNames = new Map(snapshot.columns.map((c) => [c.id, c.name]));
    return snapshot.issues.filter((i) => {
      if (i.state !== 'OPEN') return false;
      const reasons = todayReasons(
        i,
        contexts[i.id],
        privateFields[i.id],
        i.columnId ? (colNames.get(i.columnId) ?? '') : '',
        snapshot.currentUser,
        now,
      );
      return reasons.length > 0;
    }).length;
  }, [snapshot.issues, snapshot.columns, snapshot.currentUser, contexts, privateFields]);

  const hiddenRepoCount = useMemo(
    () => snapshot.repositories.filter((r) => r.isHidden).length,
    [snapshot.repositories],
  );

  const orgGroups = useMemo(() => {
    const map = new Map<string, Repository[]>();
    for (const repo of snapshot.repositories) {
      if (repo.isHidden && !filter.showHiddenRepos) continue;
      const list = map.get(repo.owner) ?? [];
      list.push(repo);
      map.set(repo.owner, list);
    }
    return Array.from(map.entries());
  }, [snapshot.repositories, filter.showHiddenRepos]);

  const toggleOrg = (owner: string) => {
    toggleOrgCollapsed(owner);
  };

  return (
    <aside
      aria-label="Workspace navigation"
      style={isOverlay ? undefined : { width: `${sidebarWidth}px` }}
      className={[
        'workspace-glass flex h-full shrink-0 flex-col border-r border-[var(--border-subtle)] bg-[var(--bg-sidebar)]',
        isOverlay ? 'w-[264px] max-w-[82vw]' : '',
      ].join(' ')}
    >
      {/* Masthead / Brand */}
      <div className="flex h-[52px] shrink-0 items-center justify-between border-b border-[var(--border-subtle)] px-4">
        <div className="flex min-w-0 items-center gap-2.5">
          <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-[var(--accent-subtle)] text-[var(--accent-hover)]">
            <GitBranch className="h-3.5 w-3.5" />
          </span>
          <span className="truncate text-[15px] font-semibold tracking-[-0.02em] text-[var(--text-primary)]">
            Kanbit
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={() => setActiveView('showcase')}
            className="inline-flex items-center gap-1 rounded px-2 py-1 text-[13px] font-medium text-[var(--text-muted)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)] ui-transition-colors"
            title="Open interactive product walkthrough"
          >
            <Play className="h-3 w-3" />
            <span>Demo</span>
          </button>

          {isOverlay && (
            <button
              type="button"
              onClick={() => {
                if (onCloseOverlay) {
                  onCloseOverlay();
                } else {
                  setSidebarOpen(false);
                }
              }}
              aria-label="Close sidebar"
              className="flex h-7 w-7 items-center justify-center rounded text-[var(--text-muted)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)] ui-transition-colors"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>
      </div>

      {/* Global Command Palette Trigger */}
      <div className="px-3 pt-3 pb-2">
        <button
          type="button"
          onClick={openCommandPalette}
          className="flex w-full items-center justify-between rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-[13px] text-[var(--text-muted)] hover:border-[var(--border-strong)] hover:text-[var(--text-secondary)] ui-transition-colors"
        >
          <span className="flex items-center gap-2 truncate">
            <Search className="h-3.5 w-3.5 shrink-0" />
            <span className="truncate">Search</span>
          </span>
          <kbd className="shrink-0 whitespace-nowrap font-mono text-[13px] text-[var(--text-muted)]">Ctrl K</kbd>
        </button>
      </div>

      {/* Scrollable Navigation Body */}
      <div className="min-h-0 flex-1 overflow-y-auto px-2 py-2">
        {/* Quick Views */}
        <nav aria-label="Quick views" className="mb-4">
          <div className="px-2 pb-1.5 text-[13px] font-medium text-[var(--text-muted)]">
            Views
          </div>
          <ul className="space-y-0.5">
            <li>
              <button
                type="button"
                onClick={() => setActiveView('today')}
                aria-current={activeView === 'today' ? 'page' : undefined}
                className={[
                  'flex w-full items-center justify-between rounded-md px-2.5 py-1.5 text-[13px] ui-transition-colors',
                  activeView === 'today'
                    ? 'bg-[var(--bg-surface-active)] font-medium text-[var(--text-primary)]'
                    : 'text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]',
                ].join(' ')}
              >
                <span className="flex items-center gap-2.5">
                  <Sun
                    className={[
                      'h-4 w-4 shrink-0',
                      activeView === 'today'
                        ? 'text-[var(--accent-hover)]'
                        : 'text-[var(--text-muted)]',
                    ].join(' ')}
                  />
                  <span>Today</span>
                </span>
                <span
                  className={[
                    'tabular-nums text-[13px]',
                    activeView === 'today'
                      ? 'text-[var(--text-secondary)]'
                      : 'text-[var(--text-muted)]',
                  ].join(' ')}
                >
                  {todayCount}
                </span>
              </button>
            </li>
            {QUICK_VIEWS.map((view) => {
              const Icon = view.icon;
              const isActive = activeView === 'workspace' && filter.quickView === view.id;
              const count = snapshot.viewCounts?.[view.countKey] ?? 0;
              return (
                <li key={view.id}>
                  <button
                    type="button"
                    onClick={() => { setActiveView('workspace'); void setFilter({ quickView: view.id }); }}
                    aria-current={isActive ? 'page' : undefined}
                    className={[
                      'flex w-full items-center justify-between rounded-md px-2.5 py-1.5 text-[13px] ui-transition-colors',
                      isActive
                        ? 'bg-[var(--bg-surface-active)] font-medium text-[var(--text-primary)]'
                        : 'text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]',
                    ].join(' ')}
                  >
                    <span className="flex items-center gap-2.5">
                      <Icon
                        className={[
                          'h-4 w-4 shrink-0',
                          isActive ? 'text-[var(--accent-hover)]' : 'text-[var(--text-muted)]',
                        ].join(' ')}
                      />
                      <span>{view.label}</span>
                    </span>
                    <span
                      className={[
                        'tabular-nums text-[13px]',
                        isActive ? 'text-[var(--text-secondary)]' : 'text-[var(--text-muted)]',
                      ].join(' ')}
                    >
                      {count}
                    </span>
                  </button>
                </li>
              );
            })}
            <li className="pt-1">
              <button
                type="button"
                onClick={() => void openClosedDrawer()}
                aria-expanded={isClosedDrawerOpen}
                className={[
                  'flex w-full items-center justify-between rounded-md px-2.5 py-1.5 text-[13px] ui-transition-colors',
                  isClosedDrawerOpen
                    ? 'bg-[var(--bg-surface-active)] font-medium text-[var(--text-primary)]'
                    : 'text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]',
                ].join(' ')}
              >
                <span className="flex items-center gap-2.5">
                  <Archive
                    className={[
                      'h-4 w-4 shrink-0',
                      isClosedDrawerOpen
                        ? 'text-[var(--accent-hover)]'
                        : 'text-[var(--text-muted)]',
                    ].join(' ')}
                  />
                  <span>Recently closed</span>
                </span>
              </button>
            </li>
            <li>
              <button
                type="button"
                onClick={() => void openHiddenDrawer()}
                aria-expanded={isHiddenDrawerOpen}
                className={[
                  'flex w-full items-center justify-between rounded-md px-2.5 py-1.5 text-[13px] ui-transition-colors',
                  isHiddenDrawerOpen
                    ? 'bg-[var(--bg-surface-active)] font-medium text-[var(--text-primary)]'
                    : 'text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]',
                ].join(' ')}
              >
                <span className="flex items-center gap-2.5">
                  <EyeOff
                    className={[
                      'h-4 w-4 shrink-0',
                      isHiddenDrawerOpen
                        ? 'text-[var(--accent-hover)]'
                        : 'text-[var(--text-muted)]',
                    ].join(' ')}
                  />
                  <span>Hidden</span>
                </span>
                {hiddenIssueCount > 0 && (
                  <span
                    className={[
                      'tabular-nums text-[13px]',
                      isHiddenDrawerOpen
                        ? 'text-[var(--text-secondary)]'
                        : 'text-[var(--text-muted)]',
                    ].join(' ')}
                  >
                    {hiddenIssueCount}
                  </span>
                )}
              </button>
            </li>
            <li>
              <button
                type="button"
                onClick={() => {
                  if (activeView !== 'workspace') setActiveView('workspace');
                  openSnoozedDrawer();
                }}
                aria-expanded={isSnoozedDrawerOpen}
                className={[
                  'flex w-full items-center justify-between rounded-md px-2.5 py-1.5 text-[13px] ui-transition-colors',
                  isSnoozedDrawerOpen
                    ? 'bg-[var(--bg-surface-active)] font-medium text-[var(--text-primary)]'
                    : 'text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]',
                ].join(' ')}
              >
                <span className="flex items-center gap-2.5">
                  <AlarmClock
                    className={[
                      'h-4 w-4 shrink-0',
                      isSnoozedDrawerOpen
                        ? 'text-[var(--accent-hover)]'
                        : 'text-[var(--text-muted)]',
                    ].join(' ')}
                  />
                  <span>Snoozed</span>
                </span>
                {snoozedCount > 0 && (
                  <span
                    className={[
                      'tabular-nums text-[13px]',
                      isSnoozedDrawerOpen
                        ? 'text-[var(--text-secondary)]'
                        : 'text-[var(--text-muted)]',
                    ].join(' ')}
                  >
                    {snoozedCount}
                  </span>
                )}
              </button>
            </li>
          </ul>
        </nav>

        <div className="mx-2 my-3 h-px bg-[var(--border-subtle)]" />

        {/* Organizations & Repositories Tree */}
        <section aria-label="Organizations and repositories">
          <div className="flex items-center justify-between px-2 pb-1.5">
            <span className="text-[13px] font-medium text-[var(--text-muted)]">
              Repositories
            </span>
            {filter.repoIds.length > 0 && (
              <button
                type="button"
                onClick={() => void setFilter({ repoIds: [] })}
                className="text-[13px] font-medium text-[var(--accent-hover)] hover:underline"
              >
                Clear ({filter.repoIds.length})
              </button>
            )}
          </div>

          <div className="space-y-1">
            {orgGroups.map(([owner, repos]) => {
              const isCollapsed = Boolean(collapsedOrgs[owner]);
              const orgOpenCount = repos.reduce((sum, r) => sum + r.openIssueCount, 0);

              return (
                <div key={owner}>
                  <button
                    type="button"
                    onClick={() => toggleOrg(owner)}
                    aria-expanded={!isCollapsed}
                    className="flex w-full items-center justify-between rounded-md px-2 py-1.5 text-[13px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)] ui-transition-colors"
                  >
                    <span className="flex items-center gap-1.5 truncate">
                      {isCollapsed ? (
                        <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                      ) : (
                        <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                      )}
                      <span className="truncate">{owner}</span>
                    </span>
                    <span className="tabular-nums text-[13px] text-[var(--text-muted)]">
                      {orgOpenCount}
                    </span>
                  </button>

                  {!isCollapsed && (
                    <ul className="mt-0.5 space-y-0.5 pl-3">
                      {repos.map((repo) => {
                        const isFiltered = filter.repoIds.includes(repo.id);
                        const repoSync = repoSyncProgress.byRepo[repo.id];
                        return (
                          <SidebarRepoItem
                            key={repo.id}
                            repo={repo}
                            isFiltered={isFiltered}
                            isRepoSyncFailed={repoSync?.state === 'failed'}
                            repoSyncError={repoSync?.error ?? null}
                            onToggleFilter={(repoId) => {
                              if (activeView !== 'workspace') setActiveView('workspace');
                              void toggleRepoFilter(repoId);
                            }}
                            onToggleHidden={(repoId) => void toggleRepoHidden(repoId)}
                          />
                        );
                      })}
                    </ul>
                  )}
                </div>
              );
            })}
          </div>
        </section>
      </div>

      {/* Sidebar Footer: Show Hidden Toggle & Account */}
      <div className="shrink-0 border-t border-[var(--border-subtle)] px-3 py-2.5 space-y-2">
        <label className="flex cursor-pointer items-center justify-between gap-2 text-[13px] text-[var(--text-secondary)]">
          <span className="truncate">
            Show hidden repos{hiddenRepoCount > 0 ? ` (${hiddenRepoCount})` : ''}
          </span>
          <input
            type="checkbox"
            checked={filter.showHiddenRepos}
            onChange={(e) => void setFilter({ showHiddenRepos: e.target.checked })}
            className="h-3.5 w-3.5 rounded accent-[var(--accent)]"
          />
        </label>

        <button
          type="button"
          onClick={openSettingsModal}
          className="flex w-full items-center justify-between rounded-md px-2 py-1.5 text-[13px] text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)] ui-transition-colors"
        >
          <span className="truncate font-medium">
            {auth.authenticated && auth.username ? `@${auth.username}` : 'Connect GitHub'}
          </span>
          <span className="text-[13px] text-[var(--text-muted)]">
            {isDemoMode ? 'Preview' : auth.authenticated ? 'Synced' : 'Offline'}
          </span>
        </button>
      </div>
    </aside>
  );
}
