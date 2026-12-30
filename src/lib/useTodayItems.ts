import { useWorkspaceClock } from '../lib/useWorkspaceClock';
import { useEffect, useMemo, useState } from 'react';
import { useBoardStore } from '../store/boardStore';
import { getBoardSnapshot } from './tauri';
import type { BoardSnapshot, Issue, IssueComment } from './types';
import { isIssueSnoozed, todayReasons, useWorkflow, type TodayReason } from './workflow';

// Recent syncs contain just the latest comments. Retain earlier participation
// from a cached discussion when determining whether someone replied to me.
function discussion(cached: IssueComment[] = [], recent: IssueComment[] = []) {
  if (!cached.length) return recent;
  if (!recent.length) return cached;
  const byId = new Map([...cached, ...recent].map((c) => [c.id, c]));
  return [...byId.values()].sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
}

export type TodayItems = ReturnType<typeof useTodayItems>;

export function useTodayItems() {
  const revision = useBoardStore(s => s.workspaceRevision);
  const board = useBoardStore((s) => s.snapshot);
  const filter = useBoardStore((s) => s.filter);
  const filtered = Boolean(filter.quickView !== 'board' || filter.repoIds.length ||
    filter.search || filter.labels.length || filter.assignee || filter.unassigned);
  const [unfiltered, setUnfiltered] = useState<BoardSnapshot | null>(null);

  useEffect(() => {
    if (!filtered) {
      setUnfiltered(null);
      return;
    }
    let active = true;
    void getBoardSnapshot({
      quickView: 'board', repoIds: [], search: '', labels: [], assignee: null,
      showHiddenRepos: filter.showHiddenRepos,
    }).then((result) => {
      if (active) setUnfiltered(result);
    }).catch(() => {
      if (active) setUnfiltered(null);
    });
    return () => { active = false; };
  }, [revision, board.currentUser, board.syncStatus.lastSyncedAt, filtered, filter.showHiddenRepos]);

  const snapshot = filtered && unfiltered && unfiltered.currentUser === board.currentUser
    ? unfiltered : board;
  const allIssues = snapshot.issues;
  const contexts = useWorkflow((s) => s.contexts);
  const fields = useWorkflow((s) => s.privateFields);

  const now = useWorkspaceClock();

  const colNames = useMemo(
    () => new Map(snapshot.columns.map((c) => [c.id, c.name])),
    [snapshot.columns],
  );

  const { attentionItems, snoozedItems } = useMemo(() => {
    const attention: Array<{ issue: Issue; reasons: TodayReason[]; columnName: string; comments: IssueComment[] }> = [];
    const snoozed: Array<{ issue: Issue; snoozeUntil: string }> = [];

    for (const issue of allIssues) {
      if (issue.state !== 'OPEN') continue;
      const f = fields[issue.id];
      const columnName = issue.columnId ? (colNames.get(issue.columnId) ?? '') : '';
      const comments = discussion(contexts[issue.id]?.comments, snapshot.recentComments?.[issue.id]);
      const reasons = todayReasons(
        issue,
        {
          dependencies: issue.dependencies ?? { blocks: [], blockedBy: [] },
          linkedPrs: issue.linkedPrs,
          subIssues: issue.subIssues,
          comments,
        },
        f,
        columnName,
        snapshot.currentUser,
        now,
        Boolean(snapshot.participatedIssueIds?.includes(issue.id)),
      );
      if (reasons.length > 0) {
        attention.push({ issue, reasons, columnName, comments });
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
  }, [allIssues, fields, contexts, colNames, snapshot.currentUser, snapshot.recentComments, snapshot.participatedIssueIds, now]);

  return { attentionItems, snoozedItems, allIssues, workspaceReady: !filtered || snapshot === unfiltered, hasIssues: allIssues.length > 0 };
}
