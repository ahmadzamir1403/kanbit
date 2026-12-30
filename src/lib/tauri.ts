import type { LinkedPr, PrAction } from './types';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import type {
  AppInstallInfo,
  AuthState,
  BoardFilter,
  BoardSnapshot,
  CreateIssueInput,
  DeviceCodePrompt,
  ExternalDragCompletedEvent,
  ExternalDragStateEvent,
  Issue,
  IssueComment,
  IssueDetail,
  IssuePatch,
  OutboxCompletedEvent,
  OutboxFailedEvent,
  ProjectV2Summary,
  QuickView,
  RepoSyncProgressEvent,
  Repository,
  SyncConfig,
  SyncReport,
  SyncStatusEvent,
  ViewCounts,
} from './types';

export function isTauriRuntime(): boolean {
  if (typeof window === 'undefined') return false;
  return '__TAURI_INTERNALS__' in window || '__TAURI__' in window;
}

// ---------------------------------------------------------------------------
// In-memory mock backend for standard browser previews (non-Tauri runtime)
// ---------------------------------------------------------------------------

const preview = isTauriRuntime() ? null : await import('./mockData');
export const initialSnapshot: BoardSnapshot = preview?.createInitialMockSnapshot() ?? {
  issues: [], columns: [], repositories: [], projects: [], pinnedIssueIds: [], currentUser: null,
  syncConfig: { mode: 'labels', activeProjectId: null, pollIntervalSecs: 60, trackingMode: 'automatic', trackedRepoIds: [] },
  syncStatus: { state: 'idle', message: null, lastSyncedAt: null, rateLimitRemaining: null, rateLimitTotal: null },
  viewCounts: { board: 0, myIssues: 0, assigned: 0, mentions: 0 },
};
export const initialAuth: AuthState = preview?.MOCK_AUTH_STATE ?? {
  authenticated: false, method: 'none', username: null, avatarUrl: null, scopes: [],
};
let mockSnapshot = preview?.createInitialMockSnapshot() ?? initialSnapshot;
let mockAuth: AuthState = { ...initialAuth, scopes: [...initialAuth.scopes] };
const mockComments: Record<string, IssueComment[]> = Object.fromEntries(
  Object.entries(preview?.MOCK_COMMENTS_BY_ISSUE ?? {}).map(([k, v]) => [k, v.map((c) => ({ ...c }))]),
);
const pendingMockRemoteComments: Array<{ issueId: string; comment: IssueComment }> = [];
if (!isTauriRuntime() && typeof window !== 'undefined') {
  (window as unknown as Record<string, unknown>).__kanbitQueueMockRemoteComment = (
    issueId: string,
    comment: IssueComment,
  ) => {
    pendingMockRemoteComments.push({ issueId, comment });
  };
}

const mockSyncListeners = new Set<(event: SyncStatusEvent) => void>();
const mockRepoSyncListeners = new Set<(event: RepoSyncProgressEvent) => void>();
const mockBoardListeners = new Set<() => void>();
const mockOutboxListeners = new Set<(event: OutboxFailedEvent) => void>();
const mockOutboxCompletedListeners = new Set<(event: OutboxCompletedEvent) => void>();
let mockOutboxSeq = 100;

function emitMockSyncStatus(status: SyncStatusEvent) {
  mockSnapshot.syncStatus = { ...status };
  mockSyncListeners.forEach((fn) => fn(mockSnapshot.syncStatus));
}

function emitMockRepoSyncProgress(event: RepoSyncProgressEvent) {
  mockRepoSyncListeners.forEach((fn) => fn(event));
}

function emitMockBoardUpdated() {
  mockBoardListeners.forEach((fn) => fn());
}

function emitMockOutboxCompleted(event: Omit<OutboxCompletedEvent, 'outboxId'>) {
  const payload: OutboxCompletedEvent = {
    ...event,
    outboxId: ++mockOutboxSeq,
  };
  if (typeof window !== 'undefined') {
    window.setTimeout(() => {
      mockOutboxCompletedListeners.forEach((fn) => fn(payload));
    }, 180);
  } else {
    mockOutboxCompletedListeners.forEach((fn) => fn(payload));
  }
}

function recomputeRepoCounts() {
  const counts = new Map<string, number>();
  for (const issue of mockSnapshot.issues) {
    if (issue.state === 'OPEN') {
      counts.set(issue.repoId, (counts.get(issue.repoId) ?? 0) + 1);
    }
  }
  mockSnapshot.repositories = mockSnapshot.repositories.map((repo) => ({
    ...repo,
    openIssueCount: counts.get(repo.id) ?? 0,
  }));
}

function getMockParticipatedIssueIds(currentUserLower: string): Set<string> {
  const ids = new Set<string>();
  if (!currentUserLower) return ids;
  for (const [issueId, comments] of Object.entries(mockComments)) {
    if (comments.some((c) => c.authorLogin.toLowerCase() === currentUserLower)) {
      ids.add(issueId);
    }
  }
  return ids;
}

function isMockMentionedOrParticipated(
  issue: Issue,
  currentUserLower: string,
  participatedIds: Set<string>,
): boolean {
  if (!currentUserLower) return false;
  const handle = `@${currentUserLower}`;
  const inTitle = issue.title.toLowerCase().includes(handle);
  const inBody = issue.body.toLowerCase().includes(handle);
  const inComments = (mockComments[issue.id] ?? []).some((c) =>
    c.body.toLowerCase().includes(handle),
  );
  return inTitle || inBody || inComments || participatedIds.has(issue.id);
}

function matchesQuickView(
  issue: Issue,
  quickView: QuickView,
  currentUserLower: string,
  participatedIds: Set<string>,
): boolean {
  if (quickView === 'board') return true;
  if (!currentUserLower) return false;
  if (quickView === 'my_issues') {
    return issue.authorLogin?.toLowerCase() === currentUserLower;
  }
  if (quickView === 'assigned') {
    return issue.assignees.some((a) => a.login.toLowerCase() === currentUserLower);
  }
  return isMockMentionedOrParticipated(issue, currentUserLower, participatedIds);
}

function filterMockIssuesExcludingQuickView(
  issues: Issue[],
  filter: BoardFilter,
  currentUserLower: string,
  participatedIds: Set<string>,
): Issue[] {
  const hiddenIds = new Set(
    mockSnapshot.repositories.filter((r) => r.isHidden).map((r) => r.id),
  );
  const query = filter.search.trim().toLowerCase();

  return issues.filter((issue) => {
    if (issue.isHidden) {
      return false;
    }
    if (!filter.includeClosed && issue.state === 'CLOSED') {
      return false;
    }
    if (!filter.showHiddenRepos && hiddenIds.has(issue.repoId)) {
      return false;
    }
    if (filter.repoIds.length > 0 && !filter.repoIds.includes(issue.repoId)) {
      return false;
    }
    if (filter.unassigned && issue.assignees.length > 0) {
      return false;
    }
    if (filter.assignee) {
      const target = filter.assignee.toLowerCase();
      const isAssigned = issue.assignees.some((a) => a.login.toLowerCase() === target);
      const isThread =
        Boolean(filter.includeParticipated) &&
        target === currentUserLower &&
        isMockMentionedOrParticipated(issue, currentUserLower, participatedIds);
      if (!isAssigned && !isThread) {
        return false;
      }
    }
    if (filter.labels.length > 0) {
      const issueLabelNames = new Set(issue.labels.map((l) => l.name.toLowerCase()));
      for (const reqLabel of filter.labels) {
        if (!issueLabelNames.has(reqLabel.toLowerCase())) return false;
      }
    }
    if (query) {
      const numberMatch = `#${issue.number}`.includes(query) || String(issue.number) === query;
      const titleMatch = issue.title.toLowerCase().includes(query);
      const repoMatch = issue.repoFullName.toLowerCase().includes(query);
      const labelMatch = issue.labels.some((l) => l.name.toLowerCase().includes(query));
      const assigneeMatch = issue.assignees.some((a) => a.login.toLowerCase().includes(query));
      if (!numberMatch && !titleMatch && !repoMatch && !labelMatch && !assigneeMatch) {
        return false;
      }
    }
    return true;
  });
}

function cloneSnapshot(filter: BoardFilter): BoardSnapshot {
  recomputeRepoCounts();
  const currentUserLower = mockSnapshot.currentUser?.toLowerCase() ?? '';
  const participatedSet = getMockParticipatedIssueIds(currentUserLower);
  const baseIssues = filterMockIssuesExcludingQuickView(
    mockSnapshot.issues,
    filter,
    currentUserLower,
    participatedSet,
  );
  const viewCounts: ViewCounts = {
    board: baseIssues.length,
    myIssues: baseIssues.filter((i) =>
      matchesQuickView(i, 'my_issues', currentUserLower, participatedSet),
    ).length,
    assigned: baseIssues.filter((i) =>
      matchesQuickView(i, 'assigned', currentUserLower, participatedSet),
    ).length,
    mentions: baseIssues.filter((i) =>
      matchesQuickView(i, 'mentions', currentUserLower, participatedSet),
    ).length,
  };
  const filteredIssues = baseIssues.filter((i) =>
    matchesQuickView(i, filter.quickView, currentUserLower, participatedSet),
  );
  return {
    columns: mockSnapshot.columns.map((c) => ({ ...c })),
    issues: filteredIssues.map((i) => ({
      ...i,
      assignees: i.assignees.map((a) => ({ ...a })),
      labels: i.labels.map((l) => ({ ...l })),
      linkedPrs: i.linkedPrs.map((p) => ({ ...p })),
      subIssues: i.subIssues.map((s) => ({ ...s })),
      dependencies: i.dependencies
        ? {
            blocks: i.dependencies.blocks.map((d) => ({ ...d })),
            blockedBy: i.dependencies.blockedBy.map((d) => ({ ...d })),
          }
        : { blocks: [], blockedBy: [] },
    })),
    repositories: mockSnapshot.repositories.map((r) => ({ ...r })),
    projects: mockSnapshot.projects.map((p) => ({ ...p })),
    pinnedIssueIds: mockSnapshot.pinnedIssueIds.filter((id) => {
      const found = mockSnapshot.issues.find((i) => i.id === id);
      return found ? !found.isHidden : true;
    }),
    participatedIssueIds: Array.from(participatedSet).sort(),
    hiddenIssueCount: mockSnapshot.issues.filter(
      (i) => i.state === 'OPEN' && Boolean(i.isHidden),
    ).length,
    syncConfig: {
      ...mockSnapshot.syncConfig,
      trackedRepoIds: [...mockSnapshot.syncConfig.trackedRepoIds],
    },
    syncStatus: { ...mockSnapshot.syncStatus },
    recentComments: Object.fromEntries(
      Object.entries(mockComments).map(([id, comments]) => [id, comments.slice(-3)]),
    ),
    currentUser: mockSnapshot.currentUser,
    viewCounts,
  };
}

// ---------------------------------------------------------------------------
// 17 Typed Tauri IPC Commands (with browser fallback)
// ---------------------------------------------------------------------------

export async function authStatus(): Promise<AuthState> {
  if (isTauriRuntime()) {
    return invoke<AuthState>('auth_status');
  }
  return { ...mockAuth, scopes: [...mockAuth.scopes] };
}

export async function authStartDeviceFlow(): Promise<DeviceCodePrompt> {
  if (isTauriRuntime()) {
    return invoke<DeviceCodePrompt>('auth_start_device_flow');
  }
  return {
    userCode: 'GHBD-4829',
    verificationUri: 'https://github.com/login/device',
    expiresIn: 900,
    interval: 5,
  };
}

export async function authImportGhCli(): Promise<AuthState> {
  if (isTauriRuntime()) {
    return invoke<AuthState>('auth_import_gh_cli');
  }
  mockAuth = {
    authenticated: true,
    method: 'gh_cli',
    username: 'mchen',
    avatarUrl: null,
    scopes: ['repo', 'read:org', 'project'],
  };
  mockSnapshot.currentUser = mockAuth.username;
  return { ...mockAuth, scopes: [...mockAuth.scopes] };
}

export async function authSetPat(token: string): Promise<AuthState> {
  if (isTauriRuntime()) {
    return invoke<AuthState>('auth_set_pat', { token });
  }
  if (!token.trim()) {
    throw new Error('Personal Access Token cannot be empty.');
  }
  mockAuth = {
    authenticated: true,
    method: 'pat',
    username: 'mchen',
    avatarUrl: null,
    scopes: ['repo', 'read:org', 'project'],
  };
  mockSnapshot.currentUser = mockAuth.username;
  return { ...mockAuth, scopes: [...mockAuth.scopes] };
}

export async function authLogout(): Promise<void> {
  if (isTauriRuntime()) {
    return invoke<void>('auth_logout');
  }
  mockAuth = {
    authenticated: false,
    method: 'none',
    username: null,
    avatarUrl: null,
    scopes: [],
  };
  mockSnapshot.currentUser = null;
}

export async function getBoardSnapshot(filter: BoardFilter): Promise<BoardSnapshot> {
  if (isTauriRuntime()) {
    return invoke<BoardSnapshot>('get_board_snapshot', { filter });
  }
  return cloneSnapshot(filter);
}

export async function getIssueDetail(issueId: string): Promise<IssueDetail> {
  if (isTauriRuntime()) {
    return invoke<IssueDetail>('get_issue_detail', { issueId });
  }
  const issue = mockSnapshot.issues.find((i) => i.id === issueId);
  if (!issue) {
    throw new Error(`Issue not found: ${issueId}`);
  }
  return {
    issue: {
      ...issue,
      assignees: issue.assignees.map((a) => ({ ...a })),
      labels: issue.labels.map((l) => ({ ...l })),
      linkedPrs: issue.linkedPrs.map((p) => ({ ...p })),
      subIssues: issue.subIssues.map((s) => ({ ...s })),
      dependencies: issue.dependencies
        ? {
            blocks: issue.dependencies.blocks.map((d) => ({ ...d })),
            blockedBy: issue.dependencies.blockedBy.map((d) => ({ ...d })),
          }
        : { blocks: [], blockedBy: [] },
    },
    comments: (mockComments[issueId] ?? []).map((c) => ({ ...c })),
  };
}

export async function listAvailableRepos(): Promise<Repository[]> {
  if (isTauriRuntime()) {
    return invoke<Repository[]>('list_available_repos');
  }
  recomputeRepoCounts();
  return mockSnapshot.repositories.map((r) => ({ ...r }));
}

export async function listAvailableProjects(): Promise<ProjectV2Summary[]> {
  if (isTauriRuntime()) {
    return invoke<ProjectV2Summary[]>('list_available_projects');
  }
  return mockSnapshot.projects.map((p) => ({ ...p }));
}

export async function setSyncConfig(config: SyncConfig): Promise<void> {
  if (isTauriRuntime()) {
    return invoke<void>('set_sync_config', { config });
  }
  mockSnapshot.syncConfig = {
    ...config,
    trackedRepoIds: [...config.trackedRepoIds],
  };
  if (config.trackingMode === 'explicit' || config.trackedRepoIds.length) {
    const tracked = new Set(config.trackedRepoIds);
    mockSnapshot.repositories = mockSnapshot.repositories.map(repo => ({
      ...repo, isHidden: !tracked.has(repo.id),
    }));
  }
  mockSnapshot.projects = mockSnapshot.projects.map((p) => ({
    ...p,
    isActive: p.id === config.activeProjectId,
  }));
  emitMockBoardUpdated();
}

export async function moveIssueColumn(
  issueId: string,
  targetColumnId: string,
): Promise<void> {
  if (isTauriRuntime()) {
    return invoke<void>('move_issue_column', { issueId, targetColumnId });
  }
  const targetCol = mockSnapshot.columns.find((c) => c.id === targetColumnId);
  const nowIso = new Date().toISOString();
  const movedIssue = mockSnapshot.issues.find((i) => i.id === issueId);
  mockSnapshot.issues = mockSnapshot.issues.map((issue) => {
    if (issue.id !== issueId) return issue;
    const filteredLabels = issue.labels.filter((l) => !l.name.startsWith('status:'));
    const nextLabels =
      targetCol?.mappedLabel && mockSnapshot.syncConfig.mode !== 'projects_v2'
        ? [...filteredLabels, { name: targetCol.mappedLabel, color: '3b4252' }]
        : filteredLabels;
    return {
      ...issue,
      columnId: targetColumnId,
      labels: nextLabels,
      updatedAt: nowIso,
    };
  });
  emitMockBoardUpdated();
  if (movedIssue) {
    emitMockOutboxCompleted({
      actionType: 'MOVE_STATUS',
      issueId: movedIssue.id,
      issueNumber: movedIssue.number,
      repoFullName: movedIssue.repoFullName,
      summary: `Moved #${movedIssue.number} to ${targetCol?.name ?? targetColumnId}`,
    });
  }
}

export async function pinIssue(issueId: string): Promise<void> {
  if (isTauriRuntime()) {
    return invoke<void>('pin_issue', { issueId });
  }
  if (!mockSnapshot.pinnedIssueIds.includes(issueId)) {
    mockSnapshot.pinnedIssueIds = [...mockSnapshot.pinnedIssueIds, issueId];
  }
  mockSnapshot.issues = mockSnapshot.issues.map((i) =>
    i.id === issueId ? { ...i, isPinned: true } : i,
  );
  emitMockBoardUpdated();
}

export async function unpinIssue(issueId: string): Promise<void> {
  if (isTauriRuntime()) {
    return invoke<void>('unpin_issue', { issueId });
  }
  mockSnapshot.pinnedIssueIds = mockSnapshot.pinnedIssueIds.filter((id) => id !== issueId);
  mockSnapshot.issues = mockSnapshot.issues.map((i) =>
    i.id === issueId ? { ...i, isPinned: false } : i,
  );
  emitMockBoardUpdated();
}

export async function hideIssue(issueId: string): Promise<void> {
  if (isTauriRuntime()) {
    return invoke<void>('hide_issue', { issueId });
  }
  mockSnapshot.issues = mockSnapshot.issues.map((i) =>
    i.id === issueId ? { ...i, isHidden: true } : i,
  );
  emitMockBoardUpdated();
}

export async function unhideIssue(issueId: string): Promise<void> {
  if (isTauriRuntime()) {
    return invoke<void>('unhide_issue', { issueId });
  }
  mockSnapshot.issues = mockSnapshot.issues.map((i) =>
    i.id === issueId ? { ...i, isHidden: false } : i,
  );
  emitMockBoardUpdated();
}

export async function getHiddenIssues(): Promise<Issue[]> {
  if (isTauriRuntime()) {
    return invoke<Issue[]>('get_hidden_issues');
  }
  return mockSnapshot.issues
    .filter((i) => i.state === 'OPEN' && Boolean(i.isHidden))
    .map((i) => ({ ...i }));
}

export async function markIssueCommentsRead(issueId: string): Promise<void> {
  if (isTauriRuntime()) {
    return invoke<void>('mark_issue_comments_read', { issueId });
  }
  mockSnapshot.issues = mockSnapshot.issues.map((i) =>
    i.id === issueId ? { ...i, newCommentsCount: 0, hasNewComments: false } : i,
  );
  emitMockBoardUpdated();
}

export async function createIssue(input: CreateIssueInput): Promise<Issue> {
  if (isTauriRuntime()) {
    return invoke<Issue>('create_issue', { input });
  }
  const repo = mockSnapshot.repositories.find((r) => r.id === input.repoId);
  if (!repo) {
    throw new Error(`Repository not found: ${input.repoId}`);
  }
  const repoIssues = mockSnapshot.issues.filter((i) => i.repoId === input.repoId);
  const nextNumber = repoIssues.reduce((max, i) => Math.max(max, i.number), 100) + 1;
  const nowIso = new Date().toISOString();
  const created: Issue = {
    id: `iss-${repo.name}-${nextNumber}-${Date.now()}`,
    repoId: repo.id,
    repoFullName: repo.fullName,
    number: nextNumber,
    title: input.title.trim(),
    body: input.body,
    state: 'OPEN',
    columnId: input.columnId ?? mockSnapshot.columns[0]?.id ?? null,
    projectItemId: mockSnapshot.syncConfig.mode !== 'labels' ? `PVTI_${nextNumber}` : null,
    parentIssueId: null,
    authorLogin: mockSnapshot.currentUser ?? 'mchen',
    assignees: input.assignees.map((login) => ({ login })),
    labels: input.labels.map((name) => ({ name, color: '1d76db' })),
    linkedPrs: [],
    subIssues: [],
    htmlUrl: `https://github.com/${repo.fullName}/issues/${nextNumber}`,
    createdAt: nowIso,
    updatedAt: nowIso,
    isPinned: false,
  };
  mockSnapshot.issues = [created, ...mockSnapshot.issues];
  recomputeRepoCounts();
  emitMockBoardUpdated();
  emitMockOutboxCompleted({
    actionType: 'CREATE_ISSUE',
    issueId: created.id,
    issueNumber: created.number,
    repoFullName: created.repoFullName,
    summary: `Created #${created.number}`,
  });
  return created;
}

export async function updateIssue(issueId: string, patch: IssuePatch): Promise<Issue> {
  if (isTauriRuntime()) {
    return invoke<Issue>('update_issue', { issueId, patch });
  }
  let updatedIssue: Issue | null = null;
  const nowIso = new Date().toISOString();
  mockSnapshot.issues = mockSnapshot.issues.map((issue) => {
    if (issue.id !== issueId) return issue;
    const nextLabels =
      patch.labels !== undefined
        ? patch.labels.map((name) => {
            const existing = issue.labels.find((l) => l.name === name);
            return existing ?? { name, color: '1d76db' };
          })
        : issue.labels;
    let nextColumnId = patch.columnId !== undefined ? patch.columnId : issue.columnId;
    if (patch.state === 'OPEN' && !nextColumnId) {
      const matchedCol = mockSnapshot.columns.find(
        (c) =>
          c.mappedLabel &&
          nextLabels.some(
            (l) => l.name.toLowerCase() === c.mappedLabel?.toLowerCase(),
          ),
      );
      nextColumnId = matchedCol?.id ?? mockSnapshot.columns[0]?.id ?? null;
    }
    updatedIssue = {
      ...issue,
      title: patch.title !== undefined ? patch.title : issue.title,
      body: patch.body !== undefined ? patch.body : issue.body,
      state: patch.state !== undefined ? patch.state : issue.state,
      columnId: nextColumnId,
      labels: nextLabels,
      assignees:
        patch.assignees !== undefined
          ? patch.assignees.map((login) => ({ login }))
          : issue.assignees,
      updatedAt: nowIso,
    };
    return updatedIssue;
  });
  if (!updatedIssue) {
    throw new Error(`Issue not found: ${issueId}`);
  }
  const finalized: Issue = updatedIssue;
  recomputeRepoCounts();
  emitMockBoardUpdated();
  const summary =
    patch.state === 'CLOSED'
      ? `Closed #${finalized.number}`
      : patch.state === 'OPEN'
        ? `Reopened #${finalized.number}`
        : `Updated #${finalized.number}`;
  emitMockOutboxCompleted({
    actionType: 'UPDATE_ISSUE',
    issueId: finalized.id,
    issueNumber: finalized.number,
    repoFullName: finalized.repoFullName,
    summary,
  });
  return finalized;
}

export async function addIssueComment(
  issueId: string,
  body: string,
): Promise<IssueComment> {
  if (isTauriRuntime()) {
    return invoke<IssueComment>('add_issue_comment', { issueId, body });
  }
  const nowIso = new Date().toISOString();
  const comment: IssueComment = {
    id: `cmt-${Date.now()}`,
    authorLogin: mockSnapshot.currentUser ?? 'mchen',
    authorAvatarUrl: null,
    body,
    createdAt: nowIso,
    updatedAt: nowIso,
  };
  mockComments[issueId] = [...(mockComments[issueId] ?? []), comment];
  const commentedIssue = mockSnapshot.issues.find((i) => i.id === issueId);
  mockSnapshot.issues = mockSnapshot.issues.map((i) =>
    i.id === issueId
      ? {
          ...i,
          commentsCount: (mockComments[issueId] ?? []).length,
          updatedAt: nowIso,
        }
      : i,
  );
  emitMockBoardUpdated();
  if (commentedIssue) {
    emitMockOutboxCompleted({
      actionType: 'ADD_COMMENT',
      issueId: commentedIssue.id,
      issueNumber: commentedIssue.number,
      repoFullName: commentedIssue.repoFullName,
      summary: `Commented on #${commentedIssue.number}`,
    });
  }
  return comment;
}

export async function updateIssueComment(
  issueId: string,
  commentId: string,
  body: string,
): Promise<IssueComment> {
  if (isTauriRuntime()) {
    return invoke<IssueComment>('update_issue_comment', {
      issueId,
      commentId,
      body,
    });
  }
  const trimmed = body.trim();
  if (!trimmed) {
    throw new Error('Comment body cannot be empty.');
  }
  const list = mockComments[issueId] ?? [];
  const idx = list.findIndex((c) => c.id === commentId);
  if (idx === -1) {
    throw new Error(`Comment not found: ${commentId}`);
  }
  const prev = list[idx];
  const nowIso = new Date(
    Math.max(Date.now(), (Date.parse(prev.createdAt) || 0) + 1000),
  ).toISOString();
  const updated: IssueComment = {
    ...prev,
    body: trimmed,
    updatedAt: nowIso,
  };
  mockComments[issueId] = list.map((c, i) => (i === idx ? updated : c));
  const commentedIssue = mockSnapshot.issues.find((i) => i.id === issueId);
  emitMockBoardUpdated();
  if (commentedIssue) {
    emitMockOutboxCompleted({
      actionType: 'UPDATE_COMMENT',
      issueId: commentedIssue.id,
      issueNumber: commentedIssue.number,
      repoFullName: commentedIssue.repoFullName,
      summary: `Updated comment on #${commentedIssue.number}`,
    });
  }
  return updated;
}

export async function getAppInstallInfo(): Promise<AppInstallInfo> {
  if (isTauriRuntime()) {
    return invoke<AppInstallInfo>('get_app_install_info');
  }
  return {
    version: '0.9.3',
    installKind: 'preview',
    supportsSelfUpdate: false,
    exePath: '',
    installedExePath: null,
  };
}

export async function launchInstalledApp(): Promise<void> {
  if (isTauriRuntime()) {
    return invoke<void>('launch_installed_app');
  }
}

export async function getRecentlyClosedIssues(
  repoIds: string[],
  limit: number,
): Promise<Issue[]> {
  if (isTauriRuntime()) {
    return invoke<Issue[]>('get_recently_closed_issues', { repoIds, limit });
  }
  const config = mockSnapshot.syncConfig;
  if (config.trackingMode === 'explicit' && !config.trackedRepoIds.length) return [];
  const clampedLimit = Math.min(100, Math.max(1, Math.floor(limit || 50)));
  const hiddenIds = new Set(
    mockSnapshot.repositories.filter((r) => r.isHidden).map((r) => r.id),
  );
  return mockSnapshot.issues
    .filter((issue) => {
      if (issue.state !== 'CLOSED') return false;
      if (repoIds.length > 0) {
        return repoIds.includes(issue.repoId);
      }
      return !hiddenIds.has(issue.repoId);
    })
    .sort(
      (a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime(),
    )
    .slice(0, clampedLimit)
    .map((i) => ({
      ...i,
      assignees: i.assignees.map((a) => ({ ...a })),
      labels: i.labels.map((l) => ({ ...l })),
      linkedPrs: i.linkedPrs.map((p) => ({ ...p })),
      subIssues: i.subIssues.map((s) => ({ ...s })),
    }));
}

export async function triggerManualSync(): Promise<SyncReport> {
  if (isTauriRuntime()) {
    return invoke<SyncReport>('trigger_manual_sync');
  }
  const activeRepos = mockSnapshot.repositories.filter((r) => !r.isHidden);
  emitMockSyncStatus({
    ...mockSnapshot.syncStatus,
    state: 'syncing',
    message: 'Syncing repositories and project items',
  });
  emitMockRepoSyncProgress({
    repoId: null,
    repoFullName: null,
    state: 'started',
    error: null,
    completed: 0,
    total: activeRepos.length,
    issuesCount: null,
  });
  const syncedAt = new Date().toISOString();
  if (pendingMockRemoteComments.length > 0) {
    const incoming = pendingMockRemoteComments.splice(0, pendingMockRemoteComments.length);
    for (const { issueId, comment } of incoming) {
      mockComments[issueId] = [...(mockComments[issueId] ?? []), comment];
      mockSnapshot.issues = mockSnapshot.issues.map((i) =>
        i.id === issueId
          ? {
              ...i,
              commentsCount: (mockComments[issueId] ?? []).length,
              newCommentsCount: (i.newCommentsCount ?? 0) + 1,
              hasNewComments: true,
              updatedAt: syncedAt,
            }
          : i,
      );
    }
  }
  for (let idx = 0; idx < activeRepos.length; idx++) {
    const repo = activeRepos[idx];
    await new Promise((resolve) => setTimeout(resolve, 75));
    mockSnapshot.repositories = mockSnapshot.repositories.map((r) =>
      r.id === repo.id ? { ...r, lastSyncedAt: syncedAt } : r,
    );
    emitMockRepoSyncProgress({
      repoId: repo.id,
      repoFullName: repo.fullName,
      state: 'done',
      error: null,
      completed: idx + 1,
      total: activeRepos.length,
      issuesCount: repo.openIssueCount,
    });
    emitMockBoardUpdated();
  }
  const remaining = Math.max(
    1,
    (mockSnapshot.syncStatus.rateLimitRemaining ?? 4842) - 2,
  );
  emitMockSyncStatus({
    state: 'idle',
    message: null,
    lastSyncedAt: syncedAt,
    rateLimitRemaining: remaining,
    rateLimitTotal: mockSnapshot.syncStatus.rateLimitTotal ?? 5000,
  });
  emitMockBoardUpdated();
  return {
    reposSynced: activeRepos.length,
    issuesUpdated: 0,
    outboxProcessed: 0,
    rateLimitRemaining: remaining,
    syncedAt,
  };
}

export async function openExternalUrl(url: string): Promise<void> {
  if (isTauriRuntime()) {
    return invoke<void>('open_external_url', { url });
  }
  window.open(url, '_blank', 'noopener,noreferrer');
}

export async function startExternalDragWatch(params: {
  issueId: string;
  issueNumber: number;
  repoFullName: string;
  url: string;
}): Promise<void> {
  if (isTauriRuntime()) {
    return invoke<void>('start_external_drag_watch', {issueId: params.issueId});
  }
}

export async function stopExternalDragWatch(): Promise<void> {
  if (isTauriRuntime()) {
    return invoke<void>('stop_external_drag_watch');
  }
}

export async function proxyGithubImage(url: string): Promise<string> {
  if (isTauriRuntime()) {
    return invoke<string>('proxy_github_image', { url });
  }
  return url;
}

export async function uploadIssueImage(
  repoFullName: string,
  filename: string,
  dataBase64: string,
): Promise<string> {
  if (isTauriRuntime()) {
    return invoke<string>('upload_issue_image', {
      repoFullName,
      filename,
      dataBase64,
    });
  }
  const cleanBase64 = dataBase64.includes('base64,')
    ? dataBase64.slice(dataBase64.indexOf('base64,') + 'base64,'.length)
    : dataBase64;
  const lower = filename.toLowerCase();
  const mime = lower.endsWith('.jpg') || lower.endsWith('.jpeg')
    ? 'image/jpeg'
    : lower.endsWith('.webp')
      ? 'image/webp'
      : lower.endsWith('.gif')
        ? 'image/gif'
        : 'image/png';
  return `data:${mime};base64,${cleanBase64}`;
}

// Local helper for toggling repo visibility in browser preview mode
export function setMockRepoHidden(repoId: string, isHidden: boolean): void {
  if (isTauriRuntime()) return;
  mockSnapshot.repositories = mockSnapshot.repositories.map((r) =>
    r.id === repoId ? { ...r, isHidden } : r,
  );
  emitMockBoardUpdated();
}

// ---------------------------------------------------------------------------
// 3 Typed Tauri Events (`sync:status`, `board:updated`, `outbox:failed`)
// ---------------------------------------------------------------------------

export async function onSyncStatus(
  handler: (event: SyncStatusEvent) => void,
): Promise<() => void> {
  if (isTauriRuntime()) {
    return listen<SyncStatusEvent>('sync:status', (event) => handler(event.payload));
  }
  mockSyncListeners.add(handler);
  return () => {
    mockSyncListeners.delete(handler);
  };
}

export async function onRepoSyncProgress(
  handler: (event: RepoSyncProgressEvent) => void,
): Promise<() => void> {
  if (isTauriRuntime()) {
    return listen<RepoSyncProgressEvent>('sync:repo', (event) => handler(event.payload));
  }
  mockRepoSyncListeners.add(handler);
  return () => {
    mockRepoSyncListeners.delete(handler);
  };
}

export async function onBoardUpdated(handler: () => void): Promise<() => void> {
  if (isTauriRuntime()) {
    return listen('board:updated', () => handler());
  }
  mockBoardListeners.add(handler);
  return () => {
    mockBoardListeners.delete(handler);
  };
}

export async function onOutboxFailed(
  handler: (event: OutboxFailedEvent) => void,
): Promise<() => void> {
  if (isTauriRuntime()) {
    return listen<OutboxFailedEvent>('outbox:failed', (event) =>
      handler(event.payload),
    );
  }
  mockOutboxListeners.add(handler);
  return () => {
    mockOutboxListeners.delete(handler);
  };
}

export async function onOutboxCompleted(
  handler: (event: OutboxCompletedEvent) => void,
): Promise<() => void> {
  if (isTauriRuntime()) {
    return listen<OutboxCompletedEvent>('outbox:completed', (event) =>
      handler(event.payload),
    );
  }
  mockOutboxCompletedListeners.add(handler);
  return () => {
    mockOutboxCompletedListeners.delete(handler);
  };
}

export async function onExternalDragState(
  handler: (event: ExternalDragStateEvent) => void,
): Promise<() => void> {
  if (isTauriRuntime()) {
    return listen<ExternalDragStateEvent>('drag-paste:state', (event) =>
      handler(event.payload),
    );
  }
  return () => {};
}

export async function onExternalDragCompleted(
  handler: (event: ExternalDragCompletedEvent) => void,
): Promise<() => void> {
  if (isTauriRuntime()) {
    return listen<ExternalDragCompletedEvent>('drag-paste:completed', (event) =>
      handler(event.payload),
    );
  }
  return () => {};
}

export async function listRepoCollaborators(repoFullName: string): Promise<import('./types').UserRef[]> {
  if (isTauriRuntime()) return invoke('list_repo_collaborators', { repoFullName });
  const logins = new Set<string>();
  for (const issue of mockSnapshot.issues.filter(i => i.repoFullName === repoFullName)) {
    if (issue.authorLogin) logins.add(issue.authorLogin);
    issue.assignees.forEach(a => logins.add(a.login));
  }
  return [...logins].sort().map(login => ({ login }));
}

export async function transferIssue(issueId: string, targetRepoId: string): Promise<Issue> {
  if (isTauriRuntime()) return invoke('transfer_issue', { issueId, targetRepoId });
  const issue = mockSnapshot.issues.find((i) => i.id === issueId);
  const repo = mockSnapshot.repositories.find((r) => r.id === targetRepoId);
  if (!issue || !repo) throw new Error('Issue or repository not found');
  if (issue.repoId === targetRepoId) throw new Error('Choose another repository');

  const sourceOwner = issue.repoFullName.split('/')[0]?.toLowerCase() ?? '';
  const targetOwner = repo.owner.toLowerCase();
  const number =
    Math.max(
      0,
      ...mockSnapshot.issues.filter((i) => i.repoId === targetRepoId).map((i) => i.number),
    ) + 1;
  const nowIso = new Date().toISOString();

  // Cross-owner move: GitHub's native transfer only works within one owner/org.
  // Create a copy in the destination repo, link it from the original, and close the original.
  if (sourceOwner !== targetOwner) {
    const newId = `iss-moved-${Date.now()}-${number}`;
    const moved: Issue = {
      ...issue,
      id: newId,
      repoId: repo.id,
      repoFullName: repo.fullName,
      number,
      state: 'OPEN',
      body: issue.body
        ? `${issue.body}\n\n---\n_Moved from ${issue.repoFullName}#${issue.number} (${issue.htmlUrl})_`
        : `_Moved from ${issue.repoFullName}#${issue.number} (${issue.htmlUrl})_`,
      htmlUrl: `https://github.com/${repo.fullName}/issues/${number}`,
      projectItemId: null,
      parentIssueId: null,
      commentsCount: 0,
      newCommentsCount: 0,
      hasNewComments: false,
      linkedPrs: [],
      subIssues: [],
      dependencies: { blocks: [], blockedBy: [] },
      createdAt: nowIso,
      updatedAt: nowIso,
      isPinned: issue.isPinned,
    };

    // Close the original issue in the source repo and clear its local pin/hide state.
    const wasPinned = issue.isPinned;
    issue.state = 'CLOSED';
    issue.isPinned = false;
    issue.updatedAt = nowIso;
    issue.commentsCount = (issue.commentsCount ?? 0) + 1;
    mockComments[issueId] = [
      ...(mockComments[issueId] ?? []),
      {
        id: `cmt-transfer-${Date.now()}`,
        authorLogin: mockSnapshot.currentUser ?? 'mchen',
        authorAvatarUrl: null,
        body: `Transferred to ${repo.fullName}#${number} (${moved.htmlUrl})`,
        createdAt: nowIso,
        updatedAt: nowIso,
      },
    ];
    if (wasPinned) {
      mockSnapshot.pinnedIssueIds = mockSnapshot.pinnedIssueIds.map((id) =>
        id === issueId ? newId : id,
      );
    }
    mockSnapshot.issues = [moved, ...mockSnapshot.issues];
    recomputeRepoCounts();
    emitMockBoardUpdated();
    return { ...moved };
  }

  Object.assign(issue, {
    repoId: repo.id,
    repoFullName: repo.fullName,
    number,
    htmlUrl: `https://github.com/${repo.fullName}/issues/${number}`,
    updatedAt: nowIso,
  });
  recomputeRepoCounts();
  emitMockBoardUpdated();
  return { ...issue };
}

export async function changeLinkedPr(issueId: string, pr: LinkedPr, action: PrAction) {
  if (isTauriRuntime()) {
    return invoke<LinkedPr[]>('change_linked_pr', {
      issueId, repo: pr.repoFullName, number: pr.number, sha: pr.headSha, action,
    });
  }
  const issue = mockSnapshot.issues.find((i) => i.id === issueId);
  if (!issue) throw new Error('Issue unavailable');
  issue.linkedPrs = issue.linkedPrs.map((item): LinkedPr =>
    item.htmlUrl !== pr.htmlUrl ? item : {
      ...item, state: action === 'close' ? 'CLOSED' : action === 'reopen'
        ? (item.mergeStateStatus === 'DRAFT' ? 'DRAFT' : 'OPEN') : 'MERGED',
    });
  return issue.linkedPrs;
}

export async function setMinimizeToTopEnabled(enabled: boolean) {
  if (isTauriRuntime()) await invoke('set_minimize_to_top_enabled', { enabled });
}
