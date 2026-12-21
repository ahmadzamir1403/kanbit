import type { Issue } from './types';

const STORAGE_KEY = 'kanbit:issue-reads:v1';

export interface IssueReads {
  since: number;
  seen: Record<string, true>;
}

function save(reads: IssueReads) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(reads));
  } catch {
    // In-memory read state still works if storage is unavailable.
  }
}

export function loadIssueReads(): IssueReads {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null');
    if (Number.isFinite(saved?.since) && saved.seen && typeof saved.seen === 'object') {
      return saved;
    }
  } catch {
    // Ignore corrupt or unavailable local data.
  }
  // Include the previous day on first launch, then keep a fixed baseline
  // so an unseen issue stays new across restarts and long absences.
  const initial = { since: Date.now() - 24 * 60 * 60 * 1000, seen: {} };
  save(initial);
  return initial;
}

export function isNewIssue(reads: IssueReads, issue: Issue) {
  // Pending local drafts receive a different ID when GitHub assigns a number.
  return (
    issue.number > 0 &&
    issue.state === 'OPEN' &&
    !reads.seen[issue.id] &&
    Date.parse(issue.createdAt) >= reads.since
  );
}

export function markIssuesSeen(reads: IssueReads, issues: Issue[]): IssueReads {
  const unread = issues.filter((issue) => isNewIssue(reads, issue));
  if (!unread.length) return reads;
  const seen = { ...reads.seen };
  for (const issue of unread) seen[issue.id] = true;
  const updated = { ...reads, seen };
  save(updated);
  return updated;
}
