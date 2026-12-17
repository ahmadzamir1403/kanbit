import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlarmClock,
  ArrowRight,
  ArrowRightLeft,
  Bell,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Copy,
  ExternalLink,
  EyeOff,
  Flame,
  GitFork,
  GitMerge,
  Link2,
  Loader2,
  Lock,
  MessageSquare,
  Pin,
  PinOff,
  RotateCcw,
  Search,
  ShieldAlert,
  Sparkles,
  Sun,
  X,
} from 'lucide-react';
import type { Issue, Repository } from '../lib/types';
import { extractErrorMessage, useBoardStore } from '../store/boardStore';
import {
  activeDependencies,
  buildBrief,
  isIssueSnoozed,
  isReminderDue,
  todayReasons,
  useWorkflow,
  type TodayReason,
} from '../lib/workflow';
import * as api from '../lib/tauri';

function toLocalDateTimeInput(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function formatLocalDateTime(value: string): string {
  const ts = Date.parse(value);
  if (!Number.isFinite(ts)) return value;
  return new Date(ts).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

function formatOverdue(value: string, now: number): string {
  const ts = Date.parse(value);
  if (!Number.isFinite(ts)) return 'Due';
  const diffMins = Math.max(0, Math.floor((now - ts) / 60_000));
  if (diffMins < 2) return 'Due now';
  if (diffMins < 60) return `Overdue ${diffMins}m`;
  const hrs = Math.floor(diffMins / 60);
  if (hrs < 24) return `Missed · ${hrs}h ago`;
  return `Missed · ${Math.floor(hrs / 24)}d ago`;
}

function presetLaterToday(): string {
  const d = new Date(Date.now() + 3 * 3_600_000);
  d.setMinutes(0, 0, 0);
  return toLocalDateTimeInput(d);
}

function presetTomorrowMorning(): string {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  d.setHours(9, 0, 0, 0);
  return toLocalDateTimeInput(d);
}

function presetNextWeek(): string {
  const d = new Date();
  const daysUntilMonday = ((8 - d.getDay()) % 7) || 7;
  d.setDate(d.getDate() + daysUntilMonday);
  d.setHours(9, 0, 0, 0);
  return toLocalDateTimeInput(d);
}

function presetInTwoHours(): string {
  const d = new Date(Date.now() + 2 * 3_600_000);
  return toLocalDateTimeInput(d);
}

// ---------------------------------------------------------------------------
// Inspector: Private Follow-up (#19) & Explicit GitHub Dependencies (#16)
// ---------------------------------------------------------------------------

export function PrivateIssueFields({ issue }: { issue: Issue }) {
  const fields = useWorkflow((s) => s.privateFields[issue.id]);
  const update = useWorkflow((s) => s.updatePrivate);
  const context = useWorkflow((s) => s.contexts[issue.id]);
  const snapshot = useBoardStore((s) => s.snapshot);
  const closedIssues = useBoardStore((s) => s.closedIssues);
  const selectIssue = useBoardStore((s) => s.selectIssue);

  const [error, setError] = useState('');
  const [loadingCtx, setLoadingCtx] = useState(false);

  const meta = useMemo(
    () => ({ title: issue.title, repoFullName: issue.repoFullName, number: issue.number }),
    [issue.title, issue.repoFullName, issue.number],
  );

  useEffect(() => {
    let active = true;
    setError('');
    setLoadingCtx(true);
    useWorkflow
      .getState()
      .refreshContext(issue.id)
      .catch((e) => {
        if (active) setError(extractErrorMessage(e, 'Unable to refresh issue context'));
      })
      .finally(() => {
        if (active) setLoadingCtx(false);
      });
    return () => {
      active = false;
    };
  }, [issue.id]);

  const deps = useMemo(
    () => activeDependencies(issue, context, snapshot.issues, closedIssues),
    [issue, context, snapshot.issues, closedIssues],
  );

  const hasAnyDeps = deps.allBlocks.length > 0 || deps.allBlockedBy.length > 0;
  const snoozedNow = isIssueSnoozed(fields);
  const reminderDue = isReminderDue(fields);
  const hasPrivateContent = Boolean(
    fields?.note?.trim() || fields?.waitingOn?.trim() || fields?.snoozeUntil || fields?.reminderAt,
  );

  const [privateOpen, setPrivateOpen] = useState(hasPrivateContent);
  const [depsOpen, setDepsOpen] = useState(hasAnyDeps);

  useEffect(() => {
    if (hasAnyDeps) setDepsOpen(true);
  }, [hasAnyDeps]);

  const knownPeople = useMemo(() => {
    const set = new Set<string>();
    for (const item of snapshot.issues) {
      if (item.authorLogin) set.add(item.authorLogin);
      for (const a of item.assignees) set.add(a.login);
    }
    return Array.from(set).sort();
  }, [snapshot.issues]);

  const handleDependencyClick = (depId: string, htmlUrl: string) => {
    const onBoard = snapshot.issues.some((i) => i.id === depId);
    if (onBoard) {
      void selectIssue(depId);
    } else if (htmlUrl) {
      void api.openExternalUrl(htmlUrl);
    }
  };

  return (
    <>
      {/* Explicit GitHub Dependencies Section (#16) */}
      <section
        aria-label="Issue dependencies"
        className="border-t border-[var(--border-subtle)] py-4"
      >
        <button
          type="button"
          onClick={() => setDepsOpen((v) => !v)}
          aria-expanded={depsOpen}
          className="flex w-full items-center justify-between gap-2 text-left"
        >
          <span className="flex items-center gap-2 text-[14px] font-semibold text-[var(--text-primary)]">
            {depsOpen ? (
              <ChevronDown className="h-4 w-4 text-[var(--text-muted)]" />
            ) : (
              <ChevronRight className="h-4 w-4 text-[var(--text-muted)]" />
            )}
            <GitFork className="h-4 w-4 text-[var(--text-muted)]" />
            <span>Dependencies</span>
          </span>
          <span className="flex items-center gap-1.5 text-[12px]">
            {deps.blockedBy.length > 0 && (
              <span className="rounded-full border border-[var(--status-warning)]/40 bg-[var(--status-warning)]/12 px-2 py-0.5 font-medium text-[var(--status-warning)]">
                Blocked · {deps.blockedBy.length}
              </span>
            )}
            {deps.blocks.length > 0 && (
              <span className="rounded-full border border-[var(--accent-border)] bg-[var(--accent-subtle)] px-2 py-0.5 font-medium text-[var(--accent-hover)]">
                Blocks {deps.blocks.length}
              </span>
            )}
            {!hasAnyDeps && (
              <span className="text-[var(--text-muted)]">
                {loadingCtx ? 'Loading...' : 'None'}
              </span>
            )}
          </span>
        </button>

        {depsOpen && (
          <div className="mt-3 space-y-3 text-[13px]">
            {error && (
              <p role="alert" className="text-[12px] text-[var(--status-warning)]">
                Refresh failed: {error}
              </p>
            )}

            {(['blockedBy', 'blocks'] as const).map((kind) => {
              const list = kind === 'blockedBy' ? deps.allBlockedBy : deps.allBlocks;
              const heading = kind === 'blockedBy' ? 'Blocked by' : 'Blocks';
              return (
                <div key={kind}>
                  <div className="mb-1.5 text-[12px] font-medium text-[var(--text-muted)]">
                    {heading} ({list.length})
                  </div>
                  {list.length === 0 ? (
                    <p className="text-[12.5px] text-[var(--text-muted)]">None</p>
                  ) : (
                    <ul className="space-y-1">
                      {list.map((d) => {
                        const onBoard = snapshot.issues.some((i) => i.id === d.id);
                        const resolvedClosed =
                          closedIssues.some((c) => c.id === d.id) || d.state === 'CLOSED';
                        return (
                          <li
                            key={d.id}
                            className="flex items-center justify-between gap-2 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5"
                          >
                            <button
                              type="button"
                              onClick={() => handleDependencyClick(d.id, d.htmlUrl)}
                              className="flex min-w-0 flex-1 items-center gap-2 text-left hover:text-[var(--accent-hover)] ui-transition-colors"
                              title={
                                onBoard
                                  ? `Open ${d.repoFullName}#${d.number} in inspector`
                                  : `Open ${d.repoFullName}#${d.number} on GitHub`
                              }
                            >
                              <span
                                className={[
                                  'h-2 w-2 shrink-0 rounded-full',
                                  resolvedClosed
                                    ? 'bg-[var(--status-merged)]'
                                    : kind === 'blockedBy'
                                      ? 'bg-[var(--status-warning)]'
                                      : 'bg-[var(--status-open)]',
                                ].join(' ')}
                                aria-hidden="true"
                              />
                              <span className="font-mono shrink-0 text-[12px] text-[var(--text-muted)]">
                                {d.repoFullName}#{d.number}
                              </span>
                              <span
                                className={[
                                  'truncate',
                                  resolvedClosed
                                    ? 'text-[var(--text-muted)] line-through'
                                    : 'text-[var(--text-primary)]',
                                ].join(' ')}
                              >
                                {d.title}
                              </span>
                            </button>
                            <div className="flex shrink-0 items-center gap-1.5">
                              {!onBoard && (
                                <span className="rounded bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[11px] text-[var(--text-muted)]">
                                  off board
                                </span>
                              )}
                              <a
                                href={d.htmlUrl}
                                target="_blank"
                                rel="noreferrer"
                                aria-label={`Open ${d.repoFullName}#${d.number} on GitHub`}
                                className="text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                              >
                                <ExternalLink className="h-3.5 w-3.5" />
                              </a>
                            </div>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Private Follow-up Section (#19) — Clearly Distinct from Public GitHub Comments */}
      <section
        aria-label="Private local follow-up"
        className="my-3 rounded-lg border border-amber-500/30 bg-amber-500/[0.05] p-3.5 text-[13px]"
      >
        <button
          type="button"
          onClick={() => setPrivateOpen((v) => !v)}
          aria-expanded={privateOpen}
          className="flex w-full items-center justify-between gap-2 text-left"
        >
          <span className="flex items-center gap-2 font-semibold text-[var(--text-primary)]">
            {privateOpen ? (
              <ChevronDown className="h-3.5 w-3.5 text-amber-400" />
            ) : (
              <ChevronRight className="h-3.5 w-3.5 text-amber-400" />
            )}
            <Lock className="h-3.5 w-3.5 text-amber-400" />
            <span>Private follow-up</span>
          </span>
          <span className="rounded-full border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[11px] font-medium text-amber-300">
            Local only · never sent to GitHub
          </span>
        </button>

        {(snoozedNow || reminderDue || fields?.waitingOn?.trim()) && !privateOpen && (
          <div className="mt-2 flex flex-wrap items-center gap-2 text-[12px] text-[var(--text-secondary)]">
            {fields?.waitingOn?.trim() && (
              <span className="rounded bg-[var(--bg-surface)] px-2 py-0.5">
                Waiting on {fields.waitingOn}
              </span>
            )}
            {snoozedNow && fields?.snoozeUntil && (
              <span className="inline-flex items-center gap-1 rounded bg-[var(--bg-surface)] px-2 py-0.5 text-amber-300">
                <AlarmClock className="h-3 w-3" />
                Snoozed until {formatLocalDateTime(fields.snoozeUntil)}
              </span>
            )}
            {reminderDue && (
              <span className="inline-flex items-center gap-1 rounded bg-amber-500/20 px-2 py-0.5 font-medium text-amber-200">
                <Bell className="h-3 w-3" />
                Reminder due
              </span>
            )}
          </div>
        )}

        {privateOpen && (
          <div className="mt-3 space-y-3">
            <div>
              <label
                htmlFor={`private-note-${issue.id}`}
                className="mb-1 block text-[12px] font-medium text-[var(--text-secondary)]"
              >
                Private note (excluded from GitHub and AI briefs)
              </label>
              <textarea
                id={`private-note-${issue.id}`}
                rows={3}
                value={fields?.note ?? ''}
                onChange={(e) => update(issue.id, { note: e.target.value }, meta)}
                placeholder="Personal context, next steps, or private scratchpad..."
                className="w-full resize-y rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2.5 py-2 text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-amber-400/70 focus:outline-none"
              />
            </div>

            <div>
              <label
                htmlFor={`waiting-on-${issue.id}`}
                className="mb-1 block text-[12px] font-medium text-[var(--text-secondary)]"
              >
                Waiting on (optional)
              </label>
              <input
                id={`waiting-on-${issue.id}`}
                list="workflow-known-people"
                type="text"
                value={fields?.waitingOn ?? ''}
                onChange={(e) => update(issue.id, { waitingOn: e.target.value }, meta)}
                placeholder="@teammate or team name..."
                className="h-8 w-full rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2.5 text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-amber-400/70 focus:outline-none"
              />
              <datalist id="workflow-known-people">
                {knownPeople.map((login) => (
                  <option key={login} value={`@${login}`} />
                ))}
              </datalist>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              {/* Snooze */}
              <div className="space-y-1.5">
                <label
                  htmlFor={`snooze-until-${issue.id}`}
                  className="flex items-center gap-1.5 text-[12px] font-medium text-[var(--text-secondary)]"
                >
                  <AlarmClock className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                  <span>Snooze until (local)</span>
                </label>
                <input
                  id={`snooze-until-${issue.id}`}
                  type="datetime-local"
                  value={fields?.snoozeUntil ?? ''}
                  onChange={(e) => update(issue.id, { snoozeUntil: e.target.value }, meta)}
                  className="h-8 w-full rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 text-[12.5px] text-[var(--text-primary)] focus:border-amber-400/70 focus:outline-none"
                />
                <div className="flex flex-wrap gap-1">
                  <button
                    type="button"
                    onClick={() => update(issue.id, { snoozeUntil: presetLaterToday() }, meta)}
                    className="rounded border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  >
                    +3h
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      update(issue.id, { snoozeUntil: presetTomorrowMorning() }, meta)
                    }
                    className="rounded border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  >
                    Tomorrow 9am
                  </button>
                  <button
                    type="button"
                    onClick={() => update(issue.id, { snoozeUntil: presetNextWeek() }, meta)}
                    className="rounded border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  >
                    Next Mon
                  </button>
                  {fields?.snoozeUntil && (
                    <button
                      type="button"
                      onClick={() => update(issue.id, { snoozeUntil: '' }, meta)}
                      className="rounded border border-amber-500/40 bg-amber-500/15 px-1.5 py-0.5 text-[11px] font-medium text-amber-200 hover:bg-amber-500/25"
                    >
                      Restore now
                    </button>
                  )}
                </div>
              </div>

              {/* Independent Reminder */}
              <div className="space-y-1.5">
                <label
                  htmlFor={`reminder-at-${issue.id}`}
                  className="flex items-center gap-1.5 text-[12px] font-medium text-[var(--text-secondary)]"
                >
                  <Bell className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                  <span>Reminder (independent)</span>
                </label>
                <input
                  id={`reminder-at-${issue.id}`}
                  type="datetime-local"
                  value={fields?.reminderAt ?? ''}
                  onChange={(e) => update(issue.id, { reminderAt: e.target.value }, meta)}
                  className="h-8 w-full rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 text-[12.5px] text-[var(--text-primary)] focus:border-amber-400/70 focus:outline-none"
                />
                <div className="flex flex-wrap gap-1">
                  <button
                    type="button"
                    onClick={() => update(issue.id, { reminderAt: presetInTwoHours() }, meta)}
                    className="rounded border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  >
                    In 2h
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      update(issue.id, { reminderAt: presetTomorrowMorning() }, meta)
                    }
                    className="rounded border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  >
                    Tomorrow 9am
                  </button>
                  {fields?.reminderAt && (
                    <button
                      type="button"
                      onClick={() => update(issue.id, { reminderAt: '' }, meta)}
                      className="rounded border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                    >
                      Dismiss
                    </button>
                  )}
                </div>
              </div>
            </div>
          </div>
        )}
      </section>
    </>
  );
}

// ---------------------------------------------------------------------------
// Card Context Menu (#13, #18, #19)
// ---------------------------------------------------------------------------

export function CardContextMenu() {
  const menu = useWorkflow((s) => s.contextMenu);
  const selected = useWorkflow((s) => s.selected);
  const privateFields = useWorkflow((s) => s.privateFields);
  const snapshot = useBoardStore((s) => s.snapshot);
  const pinIssue = useBoardStore((s) => s.pinIssue);
  const unpinIssue = useBoardStore((s) => s.unpinIssue);
  const hideIssue = useBoardStore((s) => s.hideIssue);
  const pushToast = useBoardStore((s) => s.pushToast);

  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!menu) return;
    const close = () => useWorkflow.getState().openContextMenu(null);
    const onPointerDown = (event: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) {
        close();
      }
    };
    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('scroll', close, true);
    window.addEventListener('resize', close);
    return () => {
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('resize', close);
    };
  }, [menu]);

  if (!menu) return null;
  const issue = snapshot.issues.find((i) => i.id === menu.issueId);
  if (!issue) return null;

  const isPartOfSelection = selected.includes(issue.id) && selected.length > 1;
  const briefTargetIds = isPartOfSelection ? selected : [issue.id];
  const snoozedNow = isIssueSnoozed(privateFields[issue.id]);

  const vw = typeof window !== 'undefined' ? window.innerWidth : 1200;
  const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
  const left = Math.min(menu.x, Math.max(8, vw - 248));
  const top = Math.min(menu.y, Math.max(8, vh - 260));

  const closeMenu = () => useWorkflow.getState().openContextMenu(null);

  const handleCopyLink = async () => {
    closeMenu();
    try {
      await navigator.clipboard.writeText(`${issue.htmlUrl.trimEnd()} `);
      pushToast({ kind: 'success', title: `Copied #${issue.number} link`, durationMs: 2000 });
    } catch {
      pushToast({ kind: 'error', title: 'Copy failed', message: 'Clipboard access denied.' });
    }
  };

  return (
    <div
      ref={menuRef}
      role="menu"
      aria-label={`Actions for #${issue.number}`}
      style={{ position: 'fixed', left, top, zIndex: 90 }}
      className="workspace-glass w-[236px] rounded-lg border border-[var(--border-default)] bg-[var(--bg-sidebar)] p-1.5 text-[13px] shadow-2xl"
    >
      <div className="truncate border-b border-[var(--border-subtle)] px-2.5 py-1.5 text-[11.5px] font-medium text-[var(--text-muted)]">
        {issue.repoFullName} #{issue.number}
      </div>

      <button
        type="button"
        role="menuitem"
        onClick={() => {
          closeMenu();
          useWorkflow.getState().openBrief(briefTargetIds);
        }}
        className="mt-1 flex w-full items-center gap-2.5 rounded-md px-2.5 py-1.5 text-left text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)]"
      >
        <Sparkles className="h-3.5 w-3.5 text-[var(--accent-hover)]" />
        <span>
          {isPartOfSelection ? `Copy for AI (${selected.length} selected)…` : 'Copy for AI…'}
        </span>
      </button>

      <button
        type="button"
        role="menuitem"
        onClick={() => {
          closeMenu();
          useWorkflow.getState().openTransfer(issue.id);
        }}
        className="flex w-full items-center gap-2.5 rounded-md px-2.5 py-1.5 text-left text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)]"
      >
        <ArrowRightLeft className="h-3.5 w-3.5 text-[var(--text-muted)]" />
        <span>Transfer to another repo…</span>
      </button>

      <button
        type="button"
        role="menuitem"
        onClick={() => void handleCopyLink()}
        className="flex w-full items-center gap-2.5 rounded-md px-2.5 py-1.5 text-left text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]"
      >
        <Link2 className="h-3.5 w-3.5 text-[var(--text-muted)]" />
        <span>Copy GitHub link</span>
      </button>

      <div className="my-1 h-px bg-[var(--border-subtle)]" />

      <button
        type="button"
        role="menuitem"
        onClick={() => {
          closeMenu();
          if (issue.isPinned) void unpinIssue(issue.id);
          else void pinIssue(issue.id);
        }}
        className="flex w-full items-center gap-2.5 rounded-md px-2.5 py-1.5 text-left text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]"
      >
        {issue.isPinned ? (
          <PinOff className="h-3.5 w-3.5 text-[var(--text-muted)]" />
        ) : (
          <Pin className="h-3.5 w-3.5 text-[var(--text-muted)]" />
        )}
        <span>{issue.isPinned ? 'Unpin issue' : 'Pin issue'}</span>
      </button>

      <button
        type="button"
        role="menuitem"
        onClick={() => {
          closeMenu();
          if (snoozedNow) {
            useWorkflow
              .getState()
              .updatePrivate(
                issue.id,
                { snoozeUntil: '' },
                { title: issue.title, repoFullName: issue.repoFullName, number: issue.number },
              );
            pushToast({ kind: 'success', title: `Restored #${issue.number}`, durationMs: 2200 });
          } else {
            const until = presetTomorrowMorning();
            useWorkflow
              .getState()
              .updatePrivate(
                issue.id,
                { snoozeUntil: until },
                { title: issue.title, repoFullName: issue.repoFullName, number: issue.number },
              );
            pushToast({
              kind: 'info',
              title: `Snoozed #${issue.number}`,
              message: `Until ${formatLocalDateTime(until)} (accessible in Snoozed drawer)`,
              durationMs: 3000,
            });
          }
        }}
        className="flex w-full items-center gap-2.5 rounded-md px-2.5 py-1.5 text-left text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]"
      >
        <AlarmClock className="h-3.5 w-3.5 text-[var(--text-muted)]" />
        <span>{snoozedNow ? 'Restore from snooze' : 'Snooze until tomorrow 9am'}</span>
      </button>

      <button
        type="button"
        role="menuitem"
        onClick={() => {
          closeMenu();
          void hideIssue(issue.id);
        }}
        className="flex w-full items-center gap-2.5 rounded-md px-2.5 py-1.5 text-left text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]"
      >
        <EyeOff className="h-3.5 w-3.5 text-[var(--text-muted)]" />
        <span>Hide locally</span>
      </button>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Searchable Transfer Issue Modal (#13)
// ---------------------------------------------------------------------------

export function TransferIssueModal() {
  const issueId = useWorkflow((s) => s.transferIssueId);
  const initialTargetRepoId = useWorkflow((s) => s.transferTargetRepoId);
  const snapshot = useBoardStore((s) => s.snapshot);
  const selectedIssueDetail = useBoardStore((s) => s.selectedIssueDetail);
  const pushToast = useBoardStore((s) => s.pushToast);

  const [repos, setRepos] = useState<Repository[]>([]);
  const [query, setQuery] = useState('');
  const [targetRepoId, setTargetRepoId] = useState('');
  const [isLoadingRepos, setIsLoadingRepos] = useState(false);
  const [isTransferring, setIsTransferring] = useState(false);
  const [error, setError] = useState('');
  const searchRef = useRef<HTMLInputElement | null>(null);
  const confirmRef = useRef<HTMLButtonElement | null>(null);

  const issue = useMemo(() => {
    if (!issueId) return null;
    if (selectedIssueDetail?.issue.id === issueId) return selectedIssueDetail.issue;
    return snapshot.issues.find((i) => i.id === issueId) ?? null;
  }, [issueId, selectedIssueDetail, snapshot.issues]);

  useEffect(() => {
    if (!issueId) return;
    setQuery('');
    setTargetRepoId(initialTargetRepoId ?? '');
    setError('');
    setRepos(snapshot.repositories);
    setIsLoadingRepos(true);
    let active = true;
    void api
      .listAvailableRepos()
      .then((list) => {
        if (active) setRepos(list);
      })
      .catch((err) => {
        if (active) setError(extractErrorMessage(err, 'Unable to load repositories'));
      })
      .finally(() => {
        if (active) setIsLoadingRepos(false);
      });
    window.requestAnimationFrame(() => {
      if (initialTargetRepoId) {
        confirmRef.current?.focus();
      } else {
        searchRef.current?.focus();
      }
    });
    return () => {
      active = false;
    };
  }, [issueId, initialTargetRepoId]);

  if (!issueId || !issue) return null;

  const sourceOwner = issue.repoFullName.split('/')[0]?.toLowerCase() ?? '';
  const q = query.trim().toLowerCase();
  const candidates = repos
    .filter((r) => r.id !== issue.repoId)
    .filter((r) => !q || r.fullName.toLowerCase().includes(q))
    .sort((a, b) => {
      const aSame = a.owner.toLowerCase() === sourceOwner;
      const bSame = b.owner.toLowerCase() === sourceOwner;
      if (aSame !== bSame) return aSame ? -1 : 1;
      return a.fullName.localeCompare(b.fullName);
    });

  const sameOwnerRepos = candidates.filter((r) => r.owner.toLowerCase() === sourceOwner);
  const otherOwnerRepos = candidates.filter((r) => r.owner.toLowerCase() !== sourceOwner);
  const selectedTarget = repos.find((r) => r.id === targetRepoId) ?? null;
  const isCrossOwner =
    selectedTarget !== null && selectedTarget.owner.toLowerCase() !== sourceOwner;

  const close = () => {
    if (!isTransferring) useWorkflow.getState().openTransfer(null);
  };

  const handleConfirm = async () => {
    if (!targetRepoId || isTransferring) return;
    setIsTransferring(true);
    useWorkflow.getState().setTransferBusy(true);
    setError('');
    try {
      const updated = await api.transferIssue(issue.id, targetRepoId);
      useWorkflow
        .getState()
        .migrateIssueId(issue.id, updated.id, { migrateRemoteContext: !isCrossOwner });
      if (useWorkflow.getState().privateFields[updated.id]) {
        useWorkflow.getState().updatePrivate(
          updated.id,
          {},
          { title: updated.title, repoFullName: updated.repoFullName, number: updated.number },
        );
      }
      const store = useBoardStore.getState();
      const wasSelected = store.selectedIssueId === issue.id;
      if (wasSelected) {
        useBoardStore.setState({
          selectedIssueId: updated.id,
          selectedIssueDetail: store.selectedIssueDetail
            ? {
                ...store.selectedIssueDetail,
                issue: updated,
                // A cross-owner move creates a fresh issue; comments stay with the closed original.
                comments: isCrossOwner ? [] : store.selectedIssueDetail.comments,
              }
            : null,
        });
      }
      await useBoardStore.getState().refreshSnapshot();
      void useBoardStore.getState().refreshClosedIssues();
      if (wasSelected) {
        // Cross-owner moves create a new issue, so reload comments/relations for the new ID.
        void useBoardStore.getState().selectIssue(updated.id);
      }
      if (useWorkflow.getState().transferIssueId === issue.id) {
        useWorkflow.getState().openTransfer(null);
      }
      pushToast({
        kind: 'success',
        title: isCrossOwner ? 'Issue moved & original closed' : 'Issue transferred',
        message: `${issue.repoFullName} #${issue.number} → ${updated.repoFullName} #${updated.number}`,
        durationMs: 4000,
      });
    } catch (err) {
      const message = extractErrorMessage(err, 'Unable to transfer issue');
      setError(message);
      pushToast({ kind: 'error', title: 'Transfer failed', message });
    } finally {
      setIsTransferring(false);
      useWorkflow.getState().setTransferBusy(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Transfer issue to another repository"
      onClick={close}
      className="fixed inset-0 z-[95] flex items-center justify-center bg-black/65 p-4"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="workspace-glass flex max-h-[82vh] w-full max-w-[520px] flex-col overflow-hidden rounded-xl border border-[var(--border-default)] bg-[var(--bg-sidebar)] shadow-2xl"
      >
        <header className="flex items-center justify-between gap-3 border-b border-[var(--border-subtle)] px-5 py-3.5">
          <div className="flex items-center gap-2">
            <ArrowRightLeft className="h-4 w-4 text-[var(--accent-hover)]" />
            <h2 className="text-[15px] font-semibold text-[var(--text-primary)]">
              Transfer issue
            </h2>
          </div>
          <button
            type="button"
            disabled={isTransferring}
            onClick={close}
            aria-label="Close transfer dialog"
            className="flex h-7 w-7 items-center justify-center rounded-md text-[var(--text-muted)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]"
          >
            <X className="h-4 w-4" />
          </button>
        </header>

        <div className="space-y-3 p-5">
          {/* Source -> Destination Preview */}
          <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-2.5 text-[13px]">
            <div className="truncate font-medium text-[var(--text-primary)]">
              #{issue.number} {issue.title}
            </div>
            <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[12px] text-[var(--text-muted)]">
              <span className="font-mono text-[var(--text-secondary)]">
                {issue.repoFullName}
              </span>
              <ArrowRight className="h-3.5 w-3.5 shrink-0 text-[var(--accent-hover)]" />
              <span className="font-mono font-medium text-[var(--text-primary)]">
                {selectedTarget ? selectedTarget.fullName : 'Select destination repository'}
              </span>
            </div>
          </div>

          {/* Search Input */}
          <div className="relative flex items-center">
            <Search className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-[var(--text-muted)]" />
            <input
              ref={searchRef}
              type="text"
              value={query}
              disabled={isTransferring}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search repositories..."
              aria-label="Search destination repositories"
              className="h-9 w-full rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)] pl-8 pr-3 text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
            />
          </div>

          {/* Repository List */}
          <div
            role="listbox"
            aria-label="Destination repositories"
            className="max-h-60 overflow-y-auto rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] p-1.5"
          >
            {sameOwnerRepos.length > 0 && (
              <div>
                <div className="px-2 py-1 text-[11px] font-medium uppercase tracking-wide text-[var(--text-muted)]">
                  Same owner ({issue.repoFullName.split('/')[0]})
                </div>
                {sameOwnerRepos.map((repo) => {
                  const chosen = repo.id === targetRepoId;
                  return (
                    <button
                      key={repo.id}
                      type="button"
                      role="option"
                      disabled={isTransferring}
                      aria-selected={chosen}
                      onClick={() => setTargetRepoId(repo.id)}
                      className={[
                        'flex w-full items-center justify-between rounded-md px-2.5 py-2 text-left text-[13px] ui-transition-colors',
                        chosen
                          ? 'bg-[var(--accent-subtle)] font-medium text-[var(--text-primary)]'
                          : 'text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]',
                      ].join(' ')}
                    >
                      <span className="truncate">{repo.fullName}</span>
                      {chosen && <Check className="h-4 w-4 shrink-0 text-[var(--accent-hover)]" />}
                    </button>
                  );
                })}
              </div>
            )}

            {otherOwnerRepos.length > 0 && (
              <div className={sameOwnerRepos.length > 0 ? 'mt-2 border-t border-[var(--border-subtle)] pt-2' : ''}>
                <div className="px-2 py-1 text-[11px] font-medium uppercase tracking-wide text-[var(--text-muted)]">
                  Other owners (creates copy & closes original)
                </div>
                {otherOwnerRepos.map((repo) => {
                  const chosen = repo.id === targetRepoId;
                  return (
                    <button
                      key={repo.id}
                      type="button"
                      role="option"
                      disabled={isTransferring}
                      aria-selected={chosen}
                      onClick={() => setTargetRepoId(repo.id)}
                      className={[
                        'flex w-full items-center justify-between rounded-md px-2.5 py-2 text-left text-[13px] ui-transition-colors',
                        chosen
                          ? 'bg-[var(--accent-subtle)] font-medium text-[var(--text-primary)]'
                          : 'text-[var(--text-muted)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-secondary)]',
                      ].join(' ')}
                    >
                      <span className="truncate">{repo.fullName}</span>
                      {chosen && <Check className="h-4 w-4 shrink-0 text-[var(--accent-hover)]" />}
                    </button>
                  );
                })}
              </div>
            )}

            {candidates.length === 0 && (
              <div className="py-6 text-center text-[13px] text-[var(--text-muted)]">
                {isLoadingRepos ? 'Loading repositories...' : 'No matching repositories found.'}
              </div>
            )}
          </div>

          {isCrossOwner && (
            <p className="rounded-md border border-[var(--accent-border)] bg-[var(--accent-subtle)] px-3 py-2 text-[12px] text-[var(--text-secondary)]">
              Cross-owner move: creates the issue in <strong className="text-[var(--text-primary)]">{selectedTarget?.fullName}</strong>, posts a link comment, and closes <strong className="text-[var(--text-primary)]">{issue.repoFullName}#{issue.number}</strong>.
            </p>
          )}

          {error && (
            <p role="alert" className="rounded-md border border-red-500/30 bg-red-500/10 px-3 py-2 text-[12.5px] text-red-300">
              {error}
            </p>
          )}
        </div>

        <footer className="flex items-center justify-between gap-2 border-t border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 px-5 py-3">
          <span className="text-[12px] text-[var(--text-muted)]">
            {isCrossOwner
              ? 'Original issue is closed automatically.'
              : 'GitHub moves the existing issue; status is preserved.'}
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={isTransferring}
              onClick={close}
              className="h-8 rounded-md px-3 text-[13px] text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]"
            >
              Cancel
            </button>
            <button
              ref={confirmRef}
              type="button"
              disabled={!targetRepoId || isTransferring}
              onClick={() => void handleConfirm()}
              className="inline-flex h-8 items-center gap-1.5 rounded-md bg-[var(--accent)] px-3.5 text-[13px] font-medium text-white hover:bg-[var(--accent-hover)] disabled:opacity-50"
            >
              {isTransferring && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              <span>Transfer issue</span>
            </button>
          </div>
        </footer>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Copy for AI Markdown Brief Dialog (#18)
// ---------------------------------------------------------------------------

export function BriefDialog() {
  const ids = useWorkflow((s) => s.briefIds);
  const contexts = useWorkflow((s) => s.contexts);
  const snapshot = useBoardStore((s) => s.snapshot);
  const detail = useBoardStore((s) => s.selectedIssueDetail);

  const [selectedComments, setSelectedComments] = useState<string[]>([]);
  const [customDraft, setCustomDraft] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    setSelectedComments([]);
    setCustomDraft(null);
    setError('');
    if (!ids.length) return;
    let active = true;
    setLoading(true);
    Promise.all(ids.map((id) => useWorkflow.getState().refreshContext(id)))
      .catch((e) => {
        if (active) setError(extractErrorMessage(e, 'Unable to refresh public context'));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [ids]);

  if (!ids.length) return null;

  const issues = ids
    .map(
      (id) =>
        snapshot.issues.find((i) => i.id === id) ??
        (detail?.issue.id === id ? detail.issue : undefined),
    )
    .filter((i): i is Issue => Boolean(i));

  const generatedBrief = issues
    .map((i) => buildBrief(i, contexts[i.id], selectedComments))
    .join('\n\n---\n\n');
  const activeBrief = customDraft ?? generatedBrief;

  const allCommentIds = issues.flatMap((i) => (contexts[i.id]?.comments ?? []).map((c) => c.id));

  const handleToggleComment = (commentId: string, checked: boolean) => {
    setCustomDraft(null);
    setSelectedComments((prev) =>
      checked ? [...new Set([...prev, commentId])] : prev.filter((id) => id !== commentId),
    );
  };

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(activeBrief);
      useWorkflow.getState().openBrief([]);
      useBoardStore.getState().pushToast({
        kind: 'success',
        title:
          issues.length > 1
            ? `Copied AI brief (${issues.length} issues)`
            : `Copied AI brief for #${issues[0]?.number ?? ''}`,
        message: 'Clipboard only — nothing sent externally.',
        durationMs: 2800,
      });
    } catch (e) {
      setError(extractErrorMessage(e, 'Clipboard access was denied'));
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Review AI brief"
      onClick={() => useWorkflow.getState().openBrief([])}
      className="fixed inset-0 z-[100] flex items-center justify-center bg-black/65 p-4"
    >
      <section
        onClick={(e) => e.stopPropagation()}
        className="workspace-glass flex max-h-[88vh] w-full max-w-[780px] flex-col overflow-hidden rounded-xl border border-[var(--border-default)] bg-[var(--bg-sidebar)] shadow-2xl"
      >
        <header className="flex items-center justify-between gap-3 border-b border-[var(--border-subtle)] px-5 py-3.5">
          <div>
            <div className="flex items-center gap-2">
              <Sparkles className="h-4 w-4 text-[var(--accent-hover)]" />
              <h2 className="text-[15px] font-semibold text-[var(--text-primary)]">
                Review AI brief{issues.length > 1 ? ` (${issues.length} issues)` : ''}
              </h2>
            </div>
            <p className="mt-0.5 text-[12px] text-[var(--text-muted)]">
              Public GitHub context only · Private notes & credentials excluded · Clipboard only
            </p>
          </div>
          <button
            type="button"
            onClick={() => useWorkflow.getState().openBrief([])}
            aria-label="Close AI brief dialog"
            className="flex h-7 w-7 items-center justify-center rounded-md text-[var(--text-muted)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]"
          >
            <X className="h-4 w-4" />
          </button>
        </header>

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
          {loading && (
            <div className="flex items-center gap-2 text-[12.5px] text-[var(--text-muted)]">
              <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--accent-hover)]" />
              <span>Refreshing linked issues, PRs, and comments...</span>
            </div>
          )}
          {error && (
            <p role="alert" className="rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[12.5px] text-amber-200">
              Some context could not refresh: {error}
            </p>
          )}

          {/* Comment Selector */}
          <div className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] p-3">
            <div className="mb-2 flex items-center justify-between gap-2">
              <span className="text-[12.5px] font-medium text-[var(--text-primary)]">
                Include public comments ({selectedComments.length}/{allCommentIds.length})
              </span>
              {allCommentIds.length > 0 && (
                <div className="flex items-center gap-2 text-[12px]">
                  <button
                    type="button"
                    onClick={() => {
                      setCustomDraft(null);
                      setSelectedComments(allCommentIds);
                    }}
                    className="text-[var(--accent-hover)] hover:underline"
                  >
                    Select all
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setCustomDraft(null);
                      setSelectedComments([]);
                    }}
                    className="text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                  >
                    None
                  </button>
                </div>
              )}
            </div>

            {allCommentIds.length === 0 ? (
              <p className="text-[12px] text-[var(--text-muted)]">No comments on selected issue(s).</p>
            ) : (
              <div className="max-h-36 space-y-2 overflow-y-auto pr-1 text-[12.5px]">
                {issues.map((i) => {
                  const issueComments = contexts[i.id]?.comments ?? [];
                  if (issueComments.length === 0) return null;
                  return (
                    <div key={i.id} className="space-y-1">
                      {issues.length > 1 && (
                        <div className="font-mono text-[11.5px] font-medium text-[var(--text-muted)]">
                          {i.repoFullName}#{i.number}
                        </div>
                      )}
                      {issueComments.map((c) => (
                        <label
                          key={c.id}
                          className="flex cursor-pointer items-start gap-2 rounded px-1.5 py-1 hover:bg-[var(--bg-surface-hover)]"
                        >
                          <input
                            type="checkbox"
                            checked={selectedComments.includes(c.id)}
                            onChange={(e) => handleToggleComment(c.id, e.target.checked)}
                            className="mt-0.5 h-3.5 w-3.5 shrink-0 accent-[var(--accent)]"
                          />
                          <span className="min-w-0 flex-1 text-[var(--text-secondary)]">
                            <strong className="font-medium text-[var(--text-primary)]">
                              @{c.authorLogin}
                            </strong>
                            : {c.body.replace(/\s+/g, ' ').slice(0, 140)}
                          </span>
                        </label>
                      ))}
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Markdown Preview */}
          <div>
            <div className="mb-1.5 flex items-center justify-between">
              <label
                htmlFor="ai-brief-preview"
                className="text-[12.5px] font-medium text-[var(--text-primary)]"
              >
                Markdown brief preview
              </label>
              {customDraft !== null && (
                <button
                  type="button"
                  onClick={() => setCustomDraft(null)}
                  className="text-[12px] text-[var(--accent-hover)] hover:underline"
                >
                  Reset edits
                </button>
              )}
            </div>
            <textarea
              id="ai-brief-preview"
              aria-label="Markdown brief preview"
              value={activeBrief}
              onChange={(e) => setCustomDraft(e.target.value)}
              rows={14}
              className="w-full resize-y rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] p-3 font-mono text-[12.5px] leading-relaxed text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
            />
          </div>
        </div>

        <footer className="flex items-center justify-end gap-2 border-t border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 px-5 py-3">
          <button
            type="button"
            onClick={() => useWorkflow.getState().openBrief([])}
            className="h-8 rounded-md px-3 text-[13px] text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={loading || !activeBrief.trim()}
            onClick={() => void handleCopy()}
            className="inline-flex h-8 items-center gap-1.5 rounded-md bg-[var(--accent)] px-3.5 text-[13px] font-medium text-white hover:bg-[var(--accent-hover)] disabled:opacity-50"
          >
            <Copy className="h-3.5 w-3.5" />
            <span>Copy Markdown</span>
          </button>
        </footer>
      </section>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Bulk Actions Bar (#15)
// ---------------------------------------------------------------------------

type BulkActionKind =
  | 'status'
  | 'labels-add'
  | 'labels-remove'
  | 'assign'
  | 'pin'
  | 'unpin'
  | 'hide'
  | 'close';

interface BulkResult {
  id: string;
  label: string;
  status: 'Pending' | 'Queued' | 'Synced' | 'Done locally' | 'Failed';
  error?: string;
  commentQueued?: boolean;
  updateQueued?: boolean;
}

const LOCAL_ACTIONS: BulkActionKind[] = ['pin', 'unpin', 'hide'];

const ACTION_LABELS: Record<BulkActionKind, string> = {
  status: 'Change status',
  'labels-add': 'Add labels',
  'labels-remove': 'Remove labels',
  assign: 'Set assignees',
  pin: 'Pin locally',
  unpin: 'Unpin locally',
  hide: 'Hide locally',
  close: 'Close issues',
};

export function BulkActions() {
  const ids = useWorkflow((s) => s.selected);
  const snapshot = useBoardStore((s) => s.snapshot);

  const [action, setAction] = useState<BulkActionKind>('status');
  const [value, setValue] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [results, setResults] = useState<BulkResult[]>([]);
  const [busy, setBusy] = useState(false);
  const activeActionRef = useRef<BulkActionKind>(action);
  activeActionRef.current = action;

  useEffect(() => {
    setConfirmed(false);
  }, [ids, action, value]);

  // Track async GitHub outbox completion & failure per issue ID (matching UPPERCASE Rust action_types).
  useEffect(() => {
    let stop = false;
    let offCompleted: (() => void) | undefined;
    let offFailed: (() => void) | undefined;

    const expectedActionType = (kind: BulkActionKind) =>
      kind === 'status' ? 'MOVE_STATUS' : 'UPDATE_ISSUE';

    void api
      .onOutboxCompleted((e) => {
        if (!e.issueId) return;
        const current = activeActionRef.current;
        const targetType = expectedActionType(current);
        setResults((rs) =>
          rs.map((r) => {
            if (r.id !== e.issueId) return r;
            if (e.actionType.toUpperCase() === 'ADD_COMMENT') {
              return { ...r, commentQueued: true };
            }
            if (e.actionType.toUpperCase() === targetType && r.status === 'Queued') {
              return { ...r, status: 'Synced', error: undefined };
            }
            return r;
          }),
        );
      })
      .then((off) => {
        if (stop) off();
        else offCompleted = off;
      });

    void api
      .onOutboxFailed((e) => {
        if (!e.issueId) return;
        setResults((rs) =>
          rs.map((r) => {
            if (r.id !== e.issueId) return r;
            if (e.actionType.toUpperCase() === 'ADD_COMMENT') {
              return {
                ...r,
                status: 'Failed',
                commentQueued: false,
                error: `Comment failed: ${e.error}`,
              };
            }
            return {
              ...r,
              status: 'Failed',
              updateQueued: false,
              error: e.error,
            };
          }),
        );
      })
      .then((off) => {
        if (stop) off();
        else offFailed = off;
      });

    return () => {
      stop = true;
      offCompleted?.();
      offFailed?.();
    };
  }, []);

  const issues = useMemo(
    () =>
      ids
        .map((id) => snapshot.issues.find((i) => i.id === id))
        .filter((i): i is Issue => Boolean(i)),
    [ids, snapshot.issues],
  );

  const affectedRepos = useMemo(() => {
    const counts = new Map<string, number>();
    for (const issue of issues) {
      counts.set(issue.repoFullName, (counts.get(issue.repoFullName) ?? 0) + 1);
    }
    return Array.from(counts.entries());
  }, [issues]);

  const knownLabels = useMemo(() => {
    const set = new Set<string>();
    for (const i of snapshot.issues) {
      for (const l of i.labels) {
        if (!l.name.startsWith('status:')) set.add(l.name);
      }
    }
    return Array.from(set).sort();
  }, [snapshot.issues]);

  const knownAssignees = useMemo(() => {
    const set = new Set<string>();
    if (snapshot.currentUser) set.add(snapshot.currentUser);
    for (const i of snapshot.issues) {
      if (i.authorLogin) set.add(i.authorLogin);
      for (const a of i.assignees) set.add(a.login);
    }
    return Array.from(set).sort();
  }, [snapshot.issues, snapshot.currentUser]);

  if (!ids.length && !results.length) return null;

  const isLocal = LOCAL_ACTIONS.includes(action);
  const failedCount = results.filter((r) => r.status === 'Failed').length;
  const syncedCount = results.filter(
    (r) => r.status === 'Synced' || r.status === 'Done locally',
  ).length;
  const pendingCount = results.filter(
    (r) => r.status === 'Pending' || r.status === 'Queued',
  ).length;

  const handleCopyLinks = async () => {
    try {
      await navigator.clipboard.writeText(issues.map((i) => i.htmlUrl).join('\n'));
      useBoardStore.getState().pushToast({
        kind: 'success',
        title: `Copied ${issues.length} issue links`,
        durationMs: 2200,
      });
    } catch (e) {
      useBoardStore.getState().pushToast({
        kind: 'error',
        title: 'Copy failed',
        message: extractErrorMessage(e, 'Clipboard access denied'),
      });
    }
  };

  const run = async (retryOnlyFailed = false) => {
    setBusy(true);
    const initialTargets: BulkResult[] = retryOnlyFailed
      ? results
          .filter((r) => r.status === 'Failed')
          .map((r) => ({ ...r, status: 'Pending' as const, error: undefined }))
      : issues.map((i) => ({
          id: i.id,
          label: `${i.repoFullName}#${i.number}`,
          status: 'Pending' as const,
        }));

    if (!retryOnlyFailed) {
      setResults(initialTargets);
    } else {
      setResults((prev) =>
        prev.map((r) =>
          r.status === 'Failed' ? { ...r, status: 'Pending', error: undefined } : r,
        ),
      );
    }

    for (const target of initialTargets) {
      let commentQueued = Boolean(target.commentQueued);
      let updateQueued = Boolean(target.updateQueued);
      try {
        const store = useBoardStore.getState();
        const issue = [...store.snapshot.issues, ...store.closedIssues].find(i => i.id === target.id);
        if (!issue) throw new Error('Issue no longer on this board');

        if (action === 'close') {
          if (value.trim() && !commentQueued) {
            await api.addIssueComment(issue.id, value.trim());
            commentQueued = true;
          }
          if (!updateQueued) {
            await api.updateIssue(issue.id, { state: 'CLOSED' });
            updateQueued = true;
          }
        } else if (action === 'status') {
          await api.moveIssueColumn(issue.id, value);
          updateQueued = true;
        } else if (action === 'labels-add') {
          const toAdd = value
            .split(',')
            .map((v) => v.trim())
            .filter(Boolean);
          await api.updateIssue(issue.id, {
            labels: [...new Set([...issue.labels.map((l) => l.name), ...toAdd])],
          });
          updateQueued = true;
        } else if (action === 'labels-remove') {
          const toRemove = new Set(
            value
              .split(',')
              .map((v) => v.trim().toLowerCase())
              .filter(Boolean),
          );
          await api.updateIssue(issue.id, {
            labels: issue.labels
              .map((l) => l.name)
              .filter((name) => !toRemove.has(name.toLowerCase())),
          });
          updateQueued = true;
        } else if (action === 'assign') {
          const logins = value
            .split(',')
            .map((v) => v.trim().replace(/^@/, ''))
            .filter(Boolean);
          await api.updateIssue(issue.id, { assignees: logins });
          updateQueued = true;
        } else if (action === 'pin') {
          await api.pinIssue(issue.id);
        } else if (action === 'unpin') {
          await api.unpinIssue(issue.id);
        } else if (action === 'hide') {
          await api.hideIssue(issue.id);
        }

        setResults((rs) =>
          rs.map((r) =>
            r.id === target.id
              ? {
                  ...r,
                  commentQueued,
                  updateQueued,
                  status: isLocal ? 'Done locally' : !api.isTauriRuntime() ? 'Synced' : r.status === 'Synced' ? 'Synced' : 'Queued',
                  error: undefined,
                }
              : r,
          ),
        );
      } catch (e) {
        setResults((rs) =>
          rs.map((r) =>
            r.id === target.id
              ? {
                  ...r,
                  commentQueued,
                  updateQueued,
                  status: 'Failed',
                  error: extractErrorMessage(e, 'Action failed'),
                }
              : r,
          ),
        );
      }
    }

    await useBoardStore.getState().refreshSnapshot();
    setBusy(false);
    setConfirmed(false);
  };

  const canReview =
    issues.length > 0 &&
    (action !== 'status' || Boolean(value)) &&
    (action !== 'labels-add' && action !== 'labels-remove' ? true : Boolean(value.trim()));

  return (
    <section
      aria-label="Bulk actions"
      className="workspace-glass fixed bottom-4 left-1/2 z-[65] w-[min(860px,calc(100vw-24px))] -translate-x-1/2 rounded-xl border border-[var(--accent-border)] bg-[var(--bg-surface-elevated)] p-3.5 text-[13px] shadow-2xl"
    >
      {/* Top Row: Count, Affected Repos, Quick Utility Actions */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1.5 rounded-full bg-[var(--accent-subtle)] px-2.5 py-0.5 font-semibold text-[var(--accent-hover)]">
            {ids.length} selected
          </span>
          {affectedRepos.length > 0 && (
            <span className="truncate text-[12px] text-[var(--text-secondary)]">
              {affectedRepos.length} {affectedRepos.length === 1 ? 'repo' : 'repos'}:{' '}
              {affectedRepos.map(([repo, count]) => `${repo} (${count})`).join(', ')}
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            disabled={busy || issues.length === 0}
            onClick={() => void handleCopyLinks()}
            className="inline-flex h-7 items-center gap-1.5 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 text-[12px] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] disabled:opacity-50"
          >
            <Link2 className="h-3.5 w-3.5" />
            <span>Copy links</span>
          </button>
          <button
            type="button"
            disabled={busy || issues.length === 0}
            onClick={() => useWorkflow.getState().openBrief(ids)}
            className="inline-flex h-7 items-center gap-1.5 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 text-[12px] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] disabled:opacity-50"
          >
            <Sparkles className="h-3.5 w-3.5 text-[var(--accent-hover)]" />
            <span>Copy for AI…</span>
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              useWorkflow.getState().clear();
              setResults([]);
              setConfirmed(false);
            }}
            className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-[12px] text-[var(--text-muted)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]"
            title="Clear selection (Esc)"
          >
            <X className="h-3.5 w-3.5" />
            <span>Clear</span>
          </button>
        </div>
      </div>

      {/* Action Controls Row */}
      {results.length === 0 && (
        <div className="mt-2.5 flex flex-wrap items-center gap-2 border-t border-[var(--border-subtle)] pt-2.5">
          <select
            aria-label="Bulk action"
            disabled={busy}
            value={action}
            onChange={(e) => {
              setAction(e.target.value as BulkActionKind);
              setValue('');
            }}
            className="h-8 rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2.5 text-[13px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
          >
            {(Object.keys(ACTION_LABELS) as BulkActionKind[]).map((kind) => (
              <option key={kind} value={kind} className="bg-[#13171e] text-[#eef2f7]">
                {ACTION_LABELS[kind]}
              </option>
            ))}
          </select>

          {action === 'status' && (
            <select
              aria-label="Target status"
              disabled={busy}
              value={value}
              onChange={(e) => setValue(e.target.value)}
              className="h-8 min-w-[160px] rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2.5 text-[13px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
            >
              <option value="" className="bg-[#13171e] text-[#eef2f7]">
                Choose status…
              </option>
              {snapshot.columns.map((c) => (
                <option key={c.id} value={c.id} className="bg-[#13171e] text-[#eef2f7]">
                  {c.name}
                </option>
              ))}
            </select>
          )}

          {(action === 'labels-add' || action === 'labels-remove') && (
            <>
              <input
                aria-label="Comma-separated labels"
                list="bulk-known-labels"
                disabled={busy}
                value={value}
                onChange={(e) => setValue(e.target.value)}
                placeholder="Comma-separated labels (e.g. bug, billing)"
                className="h-8 min-w-[220px] flex-1 rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2.5 text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
              />
              <datalist id="bulk-known-labels">
                {knownLabels.map((lbl) => (
                  <option key={lbl} value={lbl} />
                ))}
              </datalist>
            </>
          )}

          {action === 'assign' && (
            <>
              <input
                aria-label="Comma-separated assignees"
                list="bulk-known-assignees"
                disabled={busy}
                value={value}
                onChange={(e) => setValue(e.target.value)}
                placeholder="@usernames (leave blank to unassign all)"
                className="h-8 min-w-[220px] flex-1 rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2.5 text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
              />
              <datalist id="bulk-known-assignees">
                {knownAssignees.map((u) => (
                  <option key={u} value={u} />
                ))}
              </datalist>
            </>
          )}

          {action === 'close' && !confirmed && (
            <span className="text-[12px] text-[var(--text-muted)]">
              You’ll confirm count and optional closing comment next.
            </span>
          )}

          <div className="ml-auto flex items-center gap-2">
            {!confirmed && (
              <button
                type="button"
                disabled={!canReview || busy}
                onClick={() => setConfirmed(true)}
                className={[
                  'h-8 rounded-md px-3 text-[13px] font-medium text-white disabled:opacity-50',
                  action === 'close'
                    ? 'bg-red-600 hover:bg-red-500'
                    : 'bg-[var(--accent)] hover:bg-[var(--accent-hover)]',
                ].join(' ')}
              >
                {action === 'close' ? `Close ${issues.length}…` : 'Review action'}
              </button>
            )}
          </div>
        </div>
      )}

      {/* Confirmation Panel (with optional shared closing comment for bulk closure) */}
      {confirmed && results.length === 0 && (
        <div className="mt-2.5 space-y-2.5 rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-[13px] font-medium text-[var(--text-primary)]">
              {action === 'close'
                ? `Close ${issues.length} ${issues.length === 1 ? 'issue' : 'issues'} on GitHub across ${affectedRepos.length} ${affectedRepos.length === 1 ? 'repository' : 'repositories'}?`
                : `Apply "${ACTION_LABELS[action]}" to ${issues.length} ${issues.length === 1 ? 'issue' : 'issues'} (${isLocal ? 'local only' : 'updates GitHub'})?`}
            </p>
            <span className="text-[12px] text-[var(--text-muted)]">
              {affectedRepos.map(([r]) => r).join(', ')}
            </span>
          </div>

          {action === 'close' && (
            <textarea
              aria-label="Shared closing comment (optional)"
              rows={2}
              value={value}
              onChange={(e) => setValue(e.target.value)}
              placeholder="Optional shared closing comment posted to each issue before closing..."
              className="w-full resize-y rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 py-2 text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
            />
          )}

          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() => setConfirmed(false)}
              className="h-8 rounded-md px-3 text-[13px] text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void run(false)}
              className={[
                'inline-flex h-8 items-center gap-1.5 rounded-md px-3.5 text-[13px] font-medium text-white disabled:opacity-50',
                action === 'close'
                  ? 'bg-red-600 hover:bg-red-500'
                  : 'bg-[var(--accent)] hover:bg-[var(--accent-hover)]',
              ].join(' ')}
            >
              {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              <span>{action === 'close' ? `Confirm close (${issues.length})` : 'Apply'}</span>
            </button>
          </div>
        </div>
      )}

      {/* Per-Issue Progress & Retry Results */}
      {results.length > 0 && (
        <div className="mt-2.5 space-y-2 border-t border-[var(--border-subtle)] pt-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2 text-[12px]">
            <div className="flex items-center gap-3">
              <span className="font-medium text-[var(--status-open)]">
                {syncedCount} {isLocal ? 'done locally' : 'synced'}
              </span>
              {pendingCount > 0 && (
                <span className="text-[var(--accent-hover)]">{pendingCount} pending</span>
              )}
              {failedCount > 0 && (
                <span className="font-medium text-red-400">{failedCount} failed</span>
              )}
            </div>
            <div className="flex items-center gap-2">
              {failedCount > 0 && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void run(true)}
                  className="inline-flex h-7 items-center gap-1.5 rounded-md bg-red-600 px-2.5 text-[12px] font-medium text-white hover:bg-red-500 disabled:opacity-50"
                >
                  <RotateCcw className="h-3 w-3" />
                  <span>Retry failed ({failedCount})</span>
                </button>
              )}
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  setResults([]);
                  if (failedCount === 0) useWorkflow.getState().clear();
                }}
                className="h-7 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 text-[12px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              >
                Done
              </button>
            </div>
          </div>

          <ul className="max-h-36 space-y-1 overflow-y-auto text-[12px]">
            {results.map((r) => (
              <li
                key={r.id}
                className="flex items-center justify-between gap-2 rounded bg-[var(--bg-canvas)] px-2.5 py-1.5"
              >
                <span className="font-mono text-[var(--text-primary)]">{r.label}</span>
                <span
                  className={[
                    'truncate',
                    r.status === 'Failed'
                      ? 'text-red-400'
                      : r.status === 'Synced' || r.status === 'Done locally'
                        ? 'text-[var(--status-open)]'
                        : 'text-[var(--text-muted)]',
                  ].join(' ')}
                >
                  {r.status}
                  {r.error ? ` — ${r.error}` : ''}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------
// Dependency Card Badge & On-Demand Connections View (#16)
// ---------------------------------------------------------------------------

export function DependencyBadge({ issue }: { issue: Issue }) {
  const context = useWorkflow((s) => s.contexts[issue.id]);
  const issues = useBoardStore((s) => s.snapshot.issues);
  const closedIssues = useBoardStore((s) => s.closedIssues);
  const d = activeDependencies(issue, context, issues, closedIssues);

  if (d.blockedBy.length === 0 && d.blocks.length === 0) return null;

  const isMajorBlocker = d.blocks.length >= 2;

  return (
    <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
      {d.blockedBy.length > 0 && (
        <span
          className="inline-flex items-center gap-1 rounded-full border border-[var(--status-warning)]/45 bg-[var(--status-warning)]/12 px-2 py-0.5 text-[11px] font-medium text-[var(--status-warning)]"
          title={`Blocked by ${d.blockedBy.map((b) => `${b.repoFullName}#${b.number}`).join(', ')}`}
        >
          <ShieldAlert className="h-3 w-3 shrink-0" />
          <span>
            Blocked{d.blockedBy.length > 1 ? ` · ${d.blockedBy.length}` : ''}
          </span>
        </span>
      )}
      {d.blocks.length > 0 && (
        <span
          className={[
            'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-semibold',
            isMajorBlocker
              ? 'border-amber-400/60 bg-amber-500/20 text-amber-200 shadow-sm'
              : 'border-[var(--accent-border)] bg-[var(--accent-subtle)] text-[var(--accent-hover)]',
          ].join(' ')}
          title={`Blocks ${d.blocks.map((b) => `${b.repoFullName}#${b.number}`).join(', ')}`}
        >
          {isMajorBlocker ? (
            <Flame className="h-3 w-3 shrink-0 text-amber-300" />
          ) : (
            <GitFork className="h-3 w-3 shrink-0" />
          )}
          <span>
            {isMajorBlocker ? `Key blocker · Blocks ${d.blocks.length}` : `Blocks ${d.blocks.length}`}
          </span>
        </span>
      )}
    </div>
  );
}

export function ConnectionsView() {
  const open = useWorkflow((s) => s.showDependenciesView);
  const setOpen = useWorkflow((s) => s.setShowDependenciesView);
  const issues = useBoardStore((s) => s.snapshot.issues);
  const closedIssues = useBoardStore((s) => s.closedIssues);
  const selectIssue = useBoardStore((s) => s.selectIssue);
  const contexts = useWorkflow((s) => s.contexts);

  const analysis = useMemo(() => {
    const visibleIds = new Set(issues.map((i) => i.id));
    const blockers: Array<{
      issue: Issue;
      onBoardTargets: ReturnType<typeof activeDependencies>['blocks'];
      offBoardTargets: ReturnType<typeof activeDependencies>['blocks'];
      totalOpenBlocks: number;
    }> = [];
    let blockedCardCount = 0;

    for (const issue of issues) {
      const deps = activeDependencies(issue, contexts[issue.id], issues, closedIssues);
      if (deps.blockedBy.length > 0) blockedCardCount += 1;
      if (deps.blocks.length > 0) {
        blockers.push({
          issue,
          onBoardTargets: deps.blocks.filter((b) => visibleIds.has(b.id)),
          offBoardTargets: deps.blocks.filter((b) => !visibleIds.has(b.id)),
          totalOpenBlocks: deps.blocks.length,
        });
      }
    }

    blockers.sort((a, b) => b.totalOpenBlocks - a.totalOpenBlocks);
    return { blockers, blockedCardCount };
  }, [issues, closedIssues, contexts]);

  const totalEdges = analysis.blockers.reduce((sum, b) => sum + b.totalOpenBlocks, 0);

  return (
    <div className="shrink-0 border-b border-[var(--border-subtle)] bg-[var(--bg-sidebar)]/60 px-3 py-1.5 sm:px-4">
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => setOpen(!open)}
          aria-expanded={open}
          className={[
            'inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-[12px] font-medium ui-transition-colors',
            open
              ? 'border-[var(--accent-border)] bg-[var(--accent-subtle)] text-[var(--text-primary)]'
              : 'border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]',
          ].join(' ')}
        >
          <GitFork className="h-3.5 w-3.5 text-[var(--accent-hover)]" />
          <span>Dependencies</span>
          {totalEdges > 0 && (
            <span className="tabular-nums rounded-full bg-[var(--bg-canvas)] px-1.5 py-0.2 text-[11px] text-[var(--text-secondary)]">
              {totalEdges}
            </span>
          )}
          {analysis.blockedCardCount > 0 && (
            <span className="tabular-nums text-[11px] text-[var(--status-warning)]">
              · {analysis.blockedCardCount} blocked
            </span>
          )}
        </button>

        {open && analysis.blockers.length > 0 && (
          <span className="text-[11.5px] text-[var(--text-muted)]">
            Sorted by biggest blockers · Click any card to inspect
          </span>
        )}
      </div>

      {open && (
        <div
          role="region"
          aria-label="Visible dependency connections"
          className="mt-2 max-h-56 overflow-y-auto rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] p-3"
        >
          {analysis.blockers.length === 0 ? (
            <p className="text-[12.5px] text-[var(--text-muted)]">
              No active GitHub blocking relationships between visible cards. Off-board dependencies remain accessible inside each issue’s inspector.
            </p>
          ) : (
            <div className="space-y-2.5">
              {analysis.blockers.map(({ issue, onBoardTargets, offBoardTargets, totalOpenBlocks }) => {
                const isMajor = totalOpenBlocks >= 2;
                return (
                  <div
                    key={issue.id}
                    className="flex flex-col gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2.5 sm:flex-row sm:items-center"
                  >
                    <button
                      type="button"
                      onClick={() => void selectIssue(issue.id)}
                      className={[
                        'flex min-w-0 items-center gap-2 rounded-md border px-2.5 py-1.5 text-left text-[12.5px] ui-transition-colors sm:max-w-[300px]',
                        isMajor
                          ? 'border-amber-400/50 bg-amber-500/12 text-[var(--text-primary)] hover:bg-amber-500/20'
                          : 'border-[var(--border-default)] bg-[var(--bg-canvas)] text-[var(--text-primary)] hover:border-[var(--accent-border)]',
                      ].join(' ')}
                    >
                      {isMajor ? (
                        <Flame className="h-3.5 w-3.5 shrink-0 text-amber-300" />
                      ) : (
                        <GitFork className="h-3.5 w-3.5 shrink-0 text-[var(--accent-hover)]" />
                      )}
                      <span className="min-w-0 flex-1 truncate">
                        <span className="font-mono mr-1.5 text-[11.5px] text-[var(--text-muted)]">
                          {issue.repoFullName}#{issue.number}
                        </span>
                        <span className="font-medium">{issue.title}</span>
                      </span>
                      <span className="shrink-0 rounded-full bg-amber-500/20 px-1.5 py-0.5 text-[11px] font-semibold text-amber-200">
                        {totalOpenBlocks}
                      </span>
                    </button>

                    <div className="flex items-center gap-1.5 text-[11.5px] text-[var(--text-muted)]">
                      <ArrowRight className="h-3.5 w-3.5 shrink-0 text-[var(--accent-hover)]" />
                      <span className="hidden sm:inline">blocks</span>
                    </div>

                    <div className="flex flex-1 flex-wrap items-center gap-1.5">
                      {onBoardTargets.map((target) => (
                        <button
                          key={target.id}
                          type="button"
                          onClick={() => void selectIssue(target.id)}
                          className="inline-flex max-w-[260px] items-center gap-1.5 rounded-md border border-[var(--status-warning)]/35 bg-[var(--status-warning)]/10 px-2 py-1 text-[12px] text-[var(--text-primary)] hover:border-[var(--status-warning)]/70"
                        >
                          <span className="font-mono shrink-0 text-[11px] text-[var(--status-warning)]">
                            {target.repoFullName}#{target.number}
                          </span>
                          <span className="truncate">{target.title}</span>
                        </button>
                      ))}
                      {offBoardTargets.map((target) => (
                        <a
                          key={target.id}
                          href={target.htmlUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex max-w-[260px] items-center gap-1.5 rounded-md border border-dashed border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 py-1 text-[12px] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
                        >
                          <span className="font-mono shrink-0 text-[11px] text-[var(--text-muted)]">
                            {target.repoFullName}#{target.number}
                          </span>
                          <span className="truncate">{target.title}</span>
                          <span className="shrink-0 text-[10.5px] text-[var(--text-muted)]">
                            (off board)
                          </span>
                        </a>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Today View (#17)
// ---------------------------------------------------------------------------

function reasonBadgeClass(kind: TodayReason['kind']): string {
  switch (kind) {
    case 'reminder':
    case 'snooze_ended':
      return 'border-amber-400/40 bg-amber-500/15 text-amber-200';
    case 'pinned':
      return 'border-[var(--accent-border)] bg-[var(--accent-subtle)] text-[var(--accent-hover)]';
    case 'unread':
    case 'mention':
    case 'reply':
      return 'border-sky-400/40 bg-sky-500/15 text-sky-200';
    case 'stale':
      return 'border-[var(--status-warning)]/40 bg-[var(--status-warning)]/15 text-[var(--status-warning)]';
    case 'merged_pr':
      return 'border-purple-400/40 bg-purple-500/15 text-purple-200';
  }
}

export function TodayView() {
  const snapshot = useBoardStore((s) => s.snapshot);
  const selectIssue = useBoardStore((s) => s.selectIssue);
  const selectedIssueId = useBoardStore((s) => s.selectedIssueId);
  const contexts = useWorkflow((s) => s.contexts);
  const fields = useWorkflow((s) => s.privateFields);

  const [allIssues, setAllIssues] = useState<Issue[]>(() => snapshot.issues);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(id);
  }, []);

  // Load unfiltered cached issues across all repositories immediately while syncing.
  useEffect(() => {
    let active = true;
    void api
      .getBoardSnapshot({
        ...useBoardStore.getState().filter,
        quickView: 'board',
        repoIds: [],
        search: '',
        labels: [],
        assignee: null,
        unassigned: false,
      })
      .then((s) => {
        if (active) setAllIssues(s.issues);
      })
      .catch(() => {
        if (active) setAllIssues(snapshot.issues);
      });
    return () => {
      active = false;
    };
  }, [snapshot]);

  const colNames = useMemo(
    () => new Map(snapshot.columns.map((c) => [c.id, c.name])),
    [snapshot.columns],
  );

  const { attentionItems, snoozedItems } = useMemo(() => {
    const attention: Array<{ issue: Issue; reasons: TodayReason[]; columnName: string }> = [];
    const snoozed: Array<{ issue: Issue; snoozeUntil: string }> = [];

    for (const issue of allIssues) {
      if (issue.state !== 'OPEN') continue;
      const f = fields[issue.id];
      const columnName = issue.columnId ? (colNames.get(issue.columnId) ?? '') : '';
      const reasons = todayReasons(
        issue,
        { dependencies: issue.dependencies ?? { blocks: [], blockedBy: [] }, linkedPrs: issue.linkedPrs, subIssues: issue.subIssues, comments: snapshot.recentComments?.[issue.id] ?? contexts[issue.id]?.comments ?? [] },
        f,
        columnName,
        snapshot.currentUser,
        now,
      );
      if (reasons.length > 0) {
        attention.push({ issue, reasons, columnName });
      }
      if (isIssueSnoozed(f, now) && f?.snoozeUntil) {
        snoozed.push({ issue, snoozeUntil: f.snoozeUntil });
      }
    }

    const priorityScore = (reasons: TodayReason[]) => {
      let score = 0;
      for (const r of reasons) {
        if (r.kind === 'reminder') score += 50;
        if (r.kind === 'pinned') score += 30;
        if (r.kind === 'mention' || r.kind === 'reply') score += 25;
        if (r.kind === 'unread') score += 20;
        if (r.kind === 'merged_pr') score += 15;
        if (r.kind === 'stale') score += 10;
      }
      return score;
    };

    attention.sort((a, b) => priorityScore(b.reasons) - priorityScore(a.reasons));
    snoozed.sort((a, b) => a.snoozeUntil.localeCompare(b.snoozeUntil));

    return { attentionItems: attention, snoozedItems: snoozed };
  }, [allIssues, fields, contexts, colNames, snapshot.currentUser, now]);

  const isSyncing = snapshot.syncStatus.state === 'syncing';

  const handleOpenIssue = (issue: Issue) => {
    useWorkflow
      .getState()
      .updatePrivate(
        issue.id,
        { reviewedAt: new Date().toISOString() },
        { title: issue.title, repoFullName: issue.repoFullName, number: issue.number },
      );
    void selectIssue(issue.id);
  };

  return (
    <div className="min-h-0 flex-1 overflow-y-auto bg-[var(--bg-canvas)] px-5 py-6 sm:px-8">
      <div className="mx-auto max-w-[880px] space-y-6">
        <header className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-subtle)] pb-4">
          <div className="flex items-center gap-2.5">
            <Sun className="h-5 w-5 text-[var(--accent-hover)]" />
            <h1 className="text-[20px] font-semibold tracking-[-0.02em] text-[var(--text-primary)]">
              Today
            </h1>
            <span className="tabular-nums rounded-full border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-0.5 text-[12px] text-[var(--text-secondary)]">
              {attentionItems.length}
            </span>
          </div>
          {isSyncing && (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-[var(--accent-border)] bg-[var(--accent-subtle)] px-2.5 py-1 text-[12px] text-[var(--accent-hover)]">
              <Loader2 className="h-3 w-3 animate-spin" />
              <span>Showing cached issues while syncing…</span>
            </span>
          )}
        </header>

        {attentionItems.length === 0 ? (
          <div className="rounded-xl border border-dashed border-[var(--border-default)] bg-[var(--bg-surface)]/40 px-6 py-12 text-center">
            <CheckCircle2 className="mx-auto h-7 w-7 text-[var(--status-open)]" />
            <p className="mt-2.5 text-[14px] font-medium text-[var(--text-primary)]">
              {allIssues.length === 0
                ? 'No cached issues yet'
                : 'Nothing urgent needs attention right now'}
            </p>
            <p className="mt-1 text-[13px] text-[var(--text-muted)]">
              Pinned priorities, unread mentions, stale in-progress work, and merged PRs appear here.
            </p>
          </div>
        ) : (
          <ul className="space-y-2.5" aria-label="Today attention items">
            {attentionItems.map(({ issue, reasons, columnName }) => {
              const isSelected = selectedIssueId === issue.id;
              return (
                <li key={issue.id}>
                  <button
                    type="button"
                    onClick={() => handleOpenIssue(issue)}
                    className={[
                      'w-full rounded-lg border px-4 py-3.5 text-left ui-transition-colors',
                      isSelected
                        ? 'border-[var(--accent-border)] bg-[var(--accent-subtle)]'
                        : 'border-[var(--border-default)] bg-[var(--bg-surface)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-surface-hover)]',
                    ].join(' ')}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2 text-[12.5px] text-[var(--text-muted)]">
                      <span className="font-mono">
                        {issue.repoFullName} #{issue.number}
                      </span>
                      {columnName && (
                        <span className="rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 py-0.5 text-[11.5px] text-[var(--text-secondary)]">
                          {columnName}
                        </span>
                      )}
                    </div>

                    <div className="mt-1 text-[14.5px] font-medium leading-snug text-[var(--text-primary)]">
                      {issue.title}
                    </div>

                    <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                      {reasons.map((r, idx) => (
                        <span
                          key={`${r.kind}-${idx}`}
                          className={[
                            'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11.5px] font-medium',
                            reasonBadgeClass(r.kind),
                          ].join(' ')}
                        >
                          {r.kind === 'pinned' && <Pin className="h-3 w-3" />}
                          {r.kind === 'unread' && <MessageSquare className="h-3 w-3" />}
                          {r.kind === 'stale' && <Clock className="h-3 w-3" />}
                          {r.kind === 'merged_pr' && <GitMerge className="h-3 w-3" />}
                          {r.kind === 'reminder' && <Bell className="h-3 w-3" />}
                          <span>{r.label}</span>
                        </span>
                      ))}
                    </div>
                  </button>
                </li>
              );
            })}
          </ul>
        )}

        {/* Snoozed Section in Today View */}
        {snoozedItems.length > 0 && (
          <section className="border-t border-[var(--border-subtle)] pt-5">
            <h2 className="mb-2.5 flex items-center gap-2 text-[13.5px] font-semibold text-[var(--text-secondary)]">
              <AlarmClock className="h-4 w-4 text-[var(--text-muted)]" />
              <span>Snoozed ({snoozedItems.length})</span>
            </h2>
            <ul className="space-y-2">
              {snoozedItems.map(({ issue, snoozeUntil }) => (
                <li
                  key={issue.id}
                  className="flex items-center justify-between gap-3 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)]/70 px-3.5 py-2.5"
                >
                  <button
                    type="button"
                    onClick={() => void selectIssue(issue.id)}
                    className="min-w-0 flex-1 text-left"
                  >
                    <div className="font-mono text-[12px] text-[var(--text-muted)]">
                      {issue.repoFullName} #{issue.number} · until {formatLocalDateTime(snoozeUntil)}
                    </div>
                    <div className="truncate text-[13.5px] font-medium text-[var(--text-primary)] hover:text-[var(--accent-hover)]">
                      {issue.title}
                    </div>
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      useWorkflow.getState().updatePrivate(issue.id, { snoozeUntil: '' })
                    }
                    className="h-7 shrink-0 rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2.5 text-[12px] font-medium text-[var(--text-primary)] hover:border-[var(--border-strong)]"
                  >
                    Restore now
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Snoozed Issues Drawer (#19)
// ---------------------------------------------------------------------------

export function SnoozedIssuesDrawer() {
  const isOpen = useBoardStore((s) => s.isSnoozedDrawerOpen);
  const closeSnoozedDrawer = useBoardStore((s) => s.closeSnoozedDrawer);
  const selectIssue = useBoardStore((s) => s.selectIssue);
  const snapshot = useBoardStore((s) => s.snapshot);
  const privateFields = useWorkflow((s) => s.privateFields);
  const updatePrivate = useWorkflow((s) => s.updatePrivate);

  useEffect(() => {
    if (!isOpen) return;
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeSnoozedDrawer();
    };
    window.addEventListener('keydown', onEsc);
    return () => window.removeEventListener('keydown', onEsc);
  }, [isOpen, closeSnoozedDrawer]);

  if (!isOpen) return null;

  const now = Date.now();
  const entries = Object.entries(privateFields)
    .filter(([, f]) => isIssueSnoozed(f, now))
    .map(([id, f]) => {
      const issue = snapshot.issues.find((i) => i.id === id);
      return {
        id,
        snoozeUntil: f.snoozeUntil!,
        title: issue?.title ?? f.cachedTitle ?? 'Snoozed issue',
        repoFullName: issue?.repoFullName ?? f.cachedRepo ?? '',
        number: issue?.number ?? f.cachedNumber ?? null,
        waitingOn: f.waitingOn,
      };
    })
    .sort((a, b) => a.snoozeUntil.localeCompare(b.snoozeUntil));

  return (
    <aside
      aria-label="Snoozed issues"
      className="workspace-glass absolute inset-y-0 right-0 z-30 flex h-full w-full max-w-[min(440px,calc(100vw-24px))] flex-col border-l border-[var(--border-subtle)] bg-[var(--bg-sidebar)] shadow-2xl"
    >
      <header className="flex h-[52px] shrink-0 items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-4">
        <div className="flex min-w-0 items-center gap-2">
          <AlarmClock className="h-4 w-4 shrink-0 text-amber-400" />
          <h2 className="truncate text-[15px] font-semibold tracking-[-0.015em] text-[var(--text-primary)]">
            Snoozed issues
          </h2>
          <span className="tabular-nums text-[13px] text-[var(--text-muted)]">
            {entries.length}
          </span>
        </div>
        <button
          type="button"
          onClick={closeSnoozedDrawer}
          aria-label="Close snoozed issues drawer"
          className="flex h-7 w-7 items-center justify-center rounded-md text-[var(--text-muted)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]"
        >
          <X className="h-4 w-4" />
        </button>
      </header>

      <div className="shrink-0 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)]/50 px-4 py-2 text-[12px] text-[var(--text-muted)]">
        Snoozed locally until the chosen date and time. Restore early anytime.
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        {entries.length === 0 ? (
          <div className="flex h-48 flex-col items-center justify-center gap-1.5 px-6 text-center text-[13px]">
            <p className="font-medium text-[var(--text-secondary)]">No snoozed issues</p>
            <p className="max-w-[280px] text-[var(--text-muted)]">
              Right-click any issue card or open Private follow-up in the inspector to snooze it.
            </p>
          </div>
        ) : (
          <ul className="divide-y divide-[var(--border-subtle)]">
            {entries.map((entry) => (
              <li
                key={entry.id}
                className="flex items-start justify-between gap-3 px-4 py-3.5 hover:bg-[var(--bg-surface-hover)] ui-transition-colors"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5 text-[12px] text-[var(--text-muted)]">
                    {entry.repoFullName && <span className="truncate">{entry.repoFullName}</span>}
                    {entry.number !== null && (
                      <span className="font-mono shrink-0">#{entry.number}</span>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => void selectIssue(entry.id)}
                    className="mt-1 block w-full text-left text-[13.5px] font-medium text-[var(--text-primary)] hover:text-[var(--accent-hover)]"
                  >
                    {entry.title}
                  </button>
                  <div className="mt-1 text-[12px] text-amber-300">
                    Until {formatLocalDateTime(entry.snoozeUntil)}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => updatePrivate(entry.id, { snoozeUntil: '' })}
                  className="mt-0.5 h-7 shrink-0 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 text-[12px] font-medium text-[var(--text-primary)] hover:border-[var(--border-strong)]"
                >
                  Restore
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </aside>
  );
}

// ---------------------------------------------------------------------------
// Global Workflow Runtime (Due & Missed Reminders, Escape Handler, Overlays)
// ---------------------------------------------------------------------------

export function WorkflowRuntime() {
  const fields = useWorkflow((s) => s.privateFields);
  const snapshot = useBoardStore((s) => s.snapshot);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 30_000);
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      const wf = useWorkflow.getState();
      if (wf.contextMenu) {
        wf.openContextMenu(null);
      } else if (wf.briefIds.length > 0) {
        wf.openBrief([]);
      } else if (wf.transferIssueId !== null) {
        if (!wf.transferBusy) wf.openTransfer(null);
      } else if (wf.selected.length > 0) {
        wf.clear();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.clearInterval(id);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, []);

  const dueReminders = useMemo(
    () =>
      Object.entries(fields)
        .filter(([, f]) => isReminderDue(f, now))
        .map(([id, f]) => {
          const issue = snapshot.issues.find((i) => i.id === id);
          return {
            id,
            reminderAt: f.reminderAt!,
            title: issue?.title ?? f.cachedTitle ?? 'Saved issue reminder',
            repoFullName: issue?.repoFullName ?? f.cachedRepo ?? '',
            number: issue?.number ?? f.cachedNumber ?? null,
          };
        })
        .sort((a, b) => a.reminderAt.localeCompare(b.reminderAt)),
    [fields, snapshot.issues, now],
  );

  return (
    <>
      {dueReminders.length > 0 && (
        <div
          role="status"
          aria-live="polite"
          aria-label="Due issue reminders"
          className="workspace-glass fixed top-[60px] right-4 z-[75] w-[min(390px,calc(100vw-24px))] rounded-xl border border-amber-400/45 bg-[var(--bg-surface-elevated)] p-3 shadow-2xl"
        >
          <div className="mb-2 flex items-center justify-between gap-2 text-[12.5px] font-semibold text-amber-200">
            <span className="flex items-center gap-1.5">
              <Bell className="h-3.5 w-3.5 text-amber-300" />
              <span>
                {dueReminders.length}{' '}
                {dueReminders.length === 1 ? 'reminder due' : 'reminders due'}
              </span>
            </span>
          </div>

          <ul className="max-h-56 space-y-2 overflow-y-auto text-[12.5px]">
            {dueReminders.map((rem) => (
              <li
                key={rem.id}
                className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2.5"
              >
                <button
                  type="button"
                  onClick={() => void useBoardStore.getState().selectIssue(rem.id)}
                  className="block w-full text-left"
                >
                  <div className="flex items-center justify-between gap-2 text-[11.5px] text-[var(--text-muted)]">
                    <span className="font-mono truncate">
                      {rem.repoFullName}
                      {rem.number !== null ? ` #${rem.number}` : ''}
                    </span>
                    <span className="shrink-0 text-amber-300">
                      {formatOverdue(rem.reminderAt, now)}
                    </span>
                  </div>
                  <div className="mt-0.5 truncate font-medium text-[var(--text-primary)] hover:text-[var(--accent-hover)]">
                    {rem.title}
                  </div>
                </button>
                <div className="mt-2 flex items-center justify-end gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      const inOneHour = toLocalDateTimeInput(new Date(Date.now() + 3_600_000));
                      useWorkflow.getState().updatePrivate(rem.id, { reminderAt: inOneHour });
                    }}
                    className="rounded border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-0.5 text-[11.5px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  >
                    +1h
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      useWorkflow.getState().updatePrivate(rem.id, { reminderAt: '' })
                    }
                    className="rounded border border-amber-400/40 bg-amber-500/15 px-2 py-0.5 text-[11.5px] font-medium text-amber-200 hover:bg-amber-500/25"
                  >
                    Dismiss
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}

      <CardContextMenu />
      <TransferIssueModal />
      <BriefDialog />
      <BulkActions />
    </>
  );
}
