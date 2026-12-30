import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { invoke } from '@tauri-apps/api/core';
import { isTauriRuntime, getIssueDetail } from './tauri';
import type {
  Issue,
  IssueComment,
  IssueDependencies,
  IssueDependencyRef,
  LinkedPr,
  SubIssueRef,
} from './types';

export interface PrivateFollowUp {
  note?: string;
  waitingOn?: string;
  snoozeUntil?: string;
  reminderAt?: string;
  reviewedAt?: string;
  cachedTitle?: string;
  cachedRepo?: string;
  cachedNumber?: number;
}

export type Dependency = IssueDependencyRef;

export interface IssueContext {
  dependencies: IssueDependencies;
  comments: IssueComment[];
  linkedPrs: LinkedPr[];
  subIssues: SubIssueRef[];
}

export interface CardContextMenuState {
  issueId: string;
  x: number;
  y: number;
}

export interface TodayReason {
  kind:
    | 'assigned'
    | 'created'
    | 'pinned'
    | 'unread'
    | 'mention'
    | 'reply'
    | 'stale'
    | 'merged_pr'
    | 'reminder'
    | 'snooze_ended';
  label: string;
}

interface WorkflowState {
  privateFields: Record<string, PrivateFollowUp>;
  contexts: Record<string, IssueContext>;
  selected: string[];
  anchor: string | null;
  briefIds: string[];
  transferIssueId: string | null;
  transferTargetRepoId: string | null;
  transferBusy: boolean;
  contextMenu: CardContextMenuState | null;
  showDependenciesView: boolean;
  updatePrivate: (
    id: string,
    patch: Partial<PrivateFollowUp>,
    meta?: Pick<Issue, 'title' | 'repoFullName' | 'number'>,
  ) => void;
  migrateIssueId: (
    oldId: string,
    newId: string,
    options?: { migrateRemoteContext?: boolean },
  ) => void;
  toggle: (id: string, range: boolean, ordered: string[]) => void;
  clear: () => void;
  openBrief: (ids: string[]) => void;
  openTransfer: (issueId: string | null, initialTargetRepoId?: string | null) => void;
  setTransferBusy: (busy: boolean) => void;
  openContextMenu: (menu: CardContextMenuState | null) => void;
  setShowDependenciesView: (open: boolean) => void;
  refreshContext: (id: string, detail?: import("./types").IssueDetail) => Promise<IssueContext>;
}

export const useWorkflow = create<WorkflowState>()(
  persist(
    (set, get) => ({
      privateFields: {},
      contexts: {},
      selected: [],
      anchor: null,
      briefIds: [],
      transferIssueId: null,
      transferTargetRepoId: null,
      transferBusy: false,
      contextMenu: null,
      showDependenciesView: false,

      updatePrivate: (id, patch, meta) =>
        set((s) => {
          const prev = s.privateFields[id] ?? {};
          const next: PrivateFollowUp = {
            ...prev,
            ...patch,
            ...(meta
              ? {
                  cachedTitle: meta.title,
                  cachedRepo: meta.repoFullName,
                  cachedNumber: meta.number,
                }
              : {}),
          };
          return {
            privateFields: {
              ...s.privateFields,
              [id]: next,
            },
          };
        }),

      migrateIssueId: (oldId, newId, options) => {
        if (!oldId || !newId || oldId === newId) return;
        const migrateRemoteContext = options?.migrateRemoteContext ?? true;
        set((s) => {
          const nextPrivate = { ...s.privateFields };
          if (nextPrivate[oldId]) {
            nextPrivate[newId] = { ...nextPrivate[oldId], ...nextPrivate[newId] };
            delete nextPrivate[oldId];
          }
          const nextContexts = { ...s.contexts };
          if (nextContexts[oldId]) {
            if (migrateRemoteContext) {
              nextContexts[newId] = nextContexts[oldId];
            }
            delete nextContexts[oldId];
          }
          return {
            privateFields: nextPrivate,
            contexts: nextContexts,
            selected: s.selected.map((x) => (x === oldId ? newId : x)),
            anchor: s.anchor === oldId ? newId : s.anchor,
            briefIds: s.briefIds.map((x) => (x === oldId ? newId : x)),
          };
        });
      },

      toggle: (id, range, ordered) =>
        set((s) => {
          const a = ordered.indexOf(s.anchor ?? '');
          const b = ordered.indexOf(id);
          if (range && a >= 0 && b >= 0) {
            const ids = ordered.slice(Math.min(a, b), Math.max(a, b) + 1);
            return {
              selected: [...new Set([...s.selected, ...ids])],
              anchor: s.anchor,
            };
          }
          const exists = s.selected.includes(id);
          return {
            selected: exists ? s.selected.filter((x) => x !== id) : [...s.selected, id],
            anchor: id,
          };
        }),

      clear: () => set({ selected: [], anchor: null }),
      openBrief: (briefIds) => set({ briefIds }),
      openTransfer: (transferIssueId, initialTargetRepoId = null) =>
        set({
          transferIssueId,
          transferTargetRepoId: transferIssueId ? (initialTargetRepoId ?? null) : null,
        }),
      setTransferBusy: (transferBusy) => set({ transferBusy }),
      openContextMenu: (contextMenu) => set({ contextMenu }),
      setShowDependenciesView: (showDependenciesView) => set({ showDependenciesView }),

      refreshContext: async (id, detail) => {
        let context: IssueContext;
        if (detail) {
          const dependencies = isTauriRuntime()
            ? (await invoke<Pick<IssueContext, 'dependencies'>>('get_issue_context', { issueId: id, dependenciesOnly: true })).dependencies
            : detail.issue.dependencies ?? { blocks: [], blockedBy: [] };
          context = { dependencies, comments: detail.comments, linkedPrs: detail.issue.linkedPrs, subIssues: detail.issue.subIssues };
        } else if (isTauriRuntime()) {
          context = await invoke<IssueContext>('get_issue_context', { issueId: id });
        } else {
          const detail = await getIssueDetail(id);
          context = {
            dependencies: detail.issue.dependencies ?? { blocks: [], blockedBy: [] },
            comments: detail.comments,
            linkedPrs: detail.issue.linkedPrs,
            subIssues: detail.issue.subIssues,
          };
        }
        set((s) => ({ contexts: { ...s.contexts, [id]: context } }));
        return get().contexts[id];
      },
    }),
    {
      name: 'kanbit:private-workflow:v1',
      version: 2,
      migrate: old => ({ privateFields: (old as { privateFields?: Record<string, PrivateFollowUp> })?.privateFields ?? {} }),
      partialize: (s) => ({
        privateFields: s.privateFields,
      }),
    },
  ),
);

export function getIssueDependencies(
  issue: Issue,
  context?: IssueContext,
): IssueDependencies {
  return issue.dependencies ?? context?.dependencies ?? { blocks: [], blockedBy: [] };
}

const indexes = new WeakMap<Issue[], Map<string, Issue>>();
function byId(issues: Issue[]) {
  let index = indexes.get(issues);
  if (!index) {
    index = new Map(issues.map(issue => [issue.id, issue]));
    indexes.set(issues, index);
  }
  return index;
}

export function activeDependencies(
  issue: Issue,
  context: IssueContext | undefined,
  openIssues: Issue[],
  closedIssues: Issue[] = [],
) {
  const deps = getIssueDependencies(issue, context);
  const isOpen = (ref: Dependency) => {
    const openMatch = byId(openIssues).get(ref.id);
    if (openMatch) return openMatch.state === 'OPEN';
    const closedMatch = byId(closedIssues).get(ref.id);
    if (closedMatch) return closedMatch.state === 'OPEN';
    return ref.state === 'OPEN';
  };
  return {
    blocks: deps.blocks.filter(isOpen),
    blockedBy: deps.blockedBy.filter(isOpen),
    allBlocks: deps.blocks,
    allBlockedBy: deps.blockedBy,
  };
}

export function isIssueSnoozed(
  fields: PrivateFollowUp | undefined,
  now = Date.now(),
): boolean {
  if (!fields?.snoozeUntil) return false;
  const ts = Date.parse(fields.snoozeUntil);
  return Number.isFinite(ts) && ts > now;
}

export function isReminderDue(
  fields: PrivateFollowUp | undefined,
  now = Date.now(),
): boolean {
  if (!fields?.reminderAt) return false;
  const ts = Date.parse(fields.reminderAt);
  return Number.isFinite(ts) && ts <= now;
}

// Match a whole GitHub login, excluding email addresses, longer logins and team handles.
export function mentionsLogin(text: string, login: string): boolean {
  for (const match of text.matchAll(/(?:^|[^\w@])@([\w-]+)(?![\w/-])/g)) {
    if (match[1].toLowerCase() === login) return true;
  }
  return false;
}

export function todayReasons(
  issue: Issue,
  context: IssueContext | undefined,
  fields: PrivateFollowUp | undefined,
  columnName: string,
  username: string | null,
  now = Date.now(),
  participated = false,
): TodayReason[] {
  if (issue.state !== 'OPEN') return [];
  const reasons: TodayReason[] = [];
  const snoozedNow = isIssueSnoozed(fields, now);
  const reminderDue = isReminderDue(fields, now);

  if (reminderDue) {
    reasons.push({ kind: 'reminder', label: 'Reminder due' });
  }

  // Actively snoozed issues stay in the Snoozed section unless an independent reminder is due.
  if (snoozedNow) {
    return reasons;
  }

  if (fields?.snoozeUntil) {
    const snoozeTs = Date.parse(fields.snoozeUntil);
    const reviewedTs = fields.reviewedAt ? Date.parse(fields.reviewedAt) : 0;
    if (Number.isFinite(snoozeTs) && snoozeTs <= now && reviewedTs < snoozeTs) {
      reasons.push({ kind: 'snooze_ended', label: 'Snooze ended' });
    }
  }

  if (issue.isPinned) {
    reasons.push({ kind: 'pinned', label: 'Pinned priority' });
  }

  const login = username?.trim().toLowerCase();
  const reviewed = fields?.reviewedAt ? Date.parse(fields.reviewedAt) : 0;
  if (login) {
    const created = issue.authorLogin?.toLowerCase() === login;
    const assigned = issue.assignees.some((a) => a.login.toLowerCase() === login);
    const comments = context?.comments ?? [];
    const mentioned = (!reviewed && !created &&
      (mentionsLogin(issue.title, login) || mentionsLogin(issue.body, login))) ||
      comments.some((c) =>
        c.authorLogin.toLowerCase() !== login &&
        Date.parse(c.createdAt) > reviewed &&
        mentionsLogin(c.body, login),
      );
    if (mentioned) reasons.push({ kind: 'mention', label: 'New mention' });

    const last = comments.at(-1);
    if (
      last && last.authorLogin.toLowerCase() !== login &&
      Date.parse(last.createdAt) > reviewed &&
      (created || assigned || participated || comments.some((c) => c.authorLogin.toLowerCase() === login))
    ) {
      reasons.push({ kind: 'reply', label: `Reply from @${last.authorLogin}` });
    }

    if (assigned) reasons.push({ kind: 'assigned', label: 'Assigned to me' });
    else if (created) reasons.push({ kind: 'created', label: 'Created by me' });
  }

  // Activity can prioritize a personal issue, never qualify an unrelated one.
  if (!reasons.length) return [];

  const newCount = issue.newCommentsCount ?? 0;
  if (issue.hasNewComments && newCount > 0) {
    reasons.push({
      kind: 'unread',
      label: `${newCount} unread ${newCount === 1 ? 'comment' : 'comments'}`,
    });
  }

  const isInProgress =
    /progress|doing/i.test(columnName) ||
    issue.labels.some((l) => /in[-_\s]?progress|doing/i.test(l.name));
  const inactiveMs = now - Date.parse(issue.updatedAt);
  if (isInProgress && Number.isFinite(inactiveMs) && inactiveMs >= 3 * 86_400_000) {
    const inactiveDays = Math.floor(inactiveMs / 86_400_000);
    reasons.push({ kind: 'stale', label: `In progress · ${inactiveDays}d inactive` });
  }

  const linkedPrs =
    context && context.linkedPrs.length > 0 ? context.linkedPrs : issue.linkedPrs;
  const mergedPr = linkedPrs.find((p) => p.state === 'MERGED');
  if (mergedPr) {
    reasons.push({
      kind: 'merged_pr',
      label: `Merged PR #${mergedPr.number} · review closure`,
    });
  }

  return reasons;
}

const SECRET_PATTERNS = [
  /\bgh[pousr]_[A-Za-z0-9_]{20,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
  /\b(Bearer\s+)[A-Za-z0-9._-]{20,}\b/gi,
];

export function redactSecrets(input: string): string {
  let out = input;
  for (const pattern of SECRET_PATTERNS) {
    out = out.replace(pattern, (_match, prefix?: string) =>
      typeof prefix === 'string' && prefix.toLowerCase().startsWith('bearer')
        ? `${prefix}[REDACTED]`
        : '[REDACTED]',
    );
  }
  return out;
}

export function extractAcceptanceCriteria(body: string): string[] {
  const lines = body.split(/\r?\n/);
  const items: string[] = [];
  for (const line of lines) {
    if (/^\s*[-*]\s+\[[ xX]\]\s+/.test(line)) {
      items.push(line.trim());
    }
  }
  return items;
}

export function buildBrief(
  issue: Issue,
  context: IssueContext | undefined,
  commentIds: string[],
): string {
  // Explicit public-field allowlist. Never serialize private workflow fields or credentials.
  const subIssues =
    context && context.subIssues.length > 0 ? context.subIssues : issue.subIssues;
  const linkedPrs =
    context && context.linkedPrs.length > 0 ? context.linkedPrs : issue.linkedPrs;
  const deps = getIssueDependencies(issue, context);

  const refs = [
    ...subIssues.map(
      (s) => `- Sub-issue [#${s.number} ${s.title}](${s.htmlUrl ?? issue.htmlUrl}) (${s.state})`,
    ),
    ...deps.blocks.map(
      (d) => `- Blocks [${d.repoFullName}#${d.number}: ${d.title}](${d.htmlUrl}) (${d.state})`,
    ),
    ...deps.blockedBy.map(
      (d) => `- Blocked by [${d.repoFullName}#${d.number}: ${d.title}](${d.htmlUrl}) (${d.state})`,
    ),
    ...linkedPrs.map((p) => `- PR [#${p.number} ${p.title}](${p.htmlUrl}) (${p.state})`),
  ];

  const cleanBody = redactSecrets(issue.body || '').trim();
  const hasExplicitAcHeading = /^#{1,6}\s+acceptance\s+criteria\b/im.test(cleanBody);
  const checklist = hasExplicitAcHeading ? [] : extractAcceptanceCriteria(cleanBody);
  const acSection =
    checklist.length > 0
      ? `\n\n## Acceptance criteria\n\n${checklist.join('\n')}`
      : '';

  const selectedComments = (context?.comments ?? [])
    .filter((c) => commentIds.includes(c.id))
    .map(
      (c) =>
        `### @${c.authorLogin} · ${c.createdAt}\n\n${redactSecrets(c.body)}`,
    );

  const labelsLine = issue.labels
    .filter((l) => !l.name.startsWith('status:'))
    .map((l) => `\`${l.name}\``)
    .join(', ');

  return [
    `# ${issue.repoFullName}#${issue.number}: ${redactSecrets(issue.title)}`,
    '',
    `- **Repository:** ${issue.repoFullName}`,
    `- **Issue:** #${issue.number}`,
    `- **Source:** ${issue.htmlUrl}`,
    ...(labelsLine ? [`- **Labels:** ${labelsLine}`] : []),
    '',
    '## Description',
    '',
    cleanBody || '_No description._',
    acSection,
    '',
    '## Linked issues and pull requests',
    '',
    refs.join('\n') || '_None._',
    '',
    '## Selected comments',
    '',
    selectedComments.join('\n\n') || '_None selected._',
  ]
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
