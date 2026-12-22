import { mentionsLogin } from './workflow';
import type { TodayItems } from './useTodayItems';

type Activity = 'Assigned to you' | 'Mentioned you' | 'Replied to you';
type Seen = {
  assigned: boolean;
  mentioned: boolean;
  commentIds: string[];
  timestamp: number;
  pending?: Activity;
  at: number;
};
export type DockHistory = { sequence: number; issues: Record<string, Seen> };

export function collectActivity(
  items: TodayItems['attentionItems'], login: string, previous: DockHistory | null,
  opened: string | null, now: number,
) {
  let assigned = 0, unread = 0, newCount = 0;
  let changed = false;
  const issues: Record<string, Seen> = {};
  const rows = [];
  for (const { issue, reasons, comments } of items) {
    if (issue.isHidden || issue.number <= 0 || issue.state !== 'OPEN') continue;
    const kinds = new Set(reasons.map(r => r.kind));
    const mine = kinds.has('assigned');
    const mention = kinds.has('mention');
    const reply = kinds.has('reply');
    if (!mine && !mention && !reply) continue;
    const old = previous?.issues[issue.id];
    const bodyMention = mention && issue.authorLogin?.toLowerCase() !== login &&
      (mentionsLogin(issue.title, login) || mentionsLogin(issue.body, login));
    const last = comments.at(-1);
    const recent = comments.filter(c => c.authorLogin.toLowerCase() !== login &&
      ((mention && mentionsLogin(c.body, login)) || (reply && c.id === last?.id)));
    const newest = recent.at(-1);
    const timestamp = Math.max(old?.timestamp ?? 0, Date.parse(last?.createdAt ?? '') || 0);
    // Remember all comments at the watermark, including our own. Loading an
    // older discussion or receiving the same sync twice must not alert again.
    const commentIds = comments.filter(c => Date.parse(c.createdAt) === timestamp).map(c => c.id);
    if (old?.timestamp === timestamp) {
      for (const id of old.commentIds) if (!commentIds.includes(id)) commentIds.push(id);
    }
    const incoming = recent.filter(c => !old || Date.parse(c.createdAt) > old.timestamp ||
      (Date.parse(c.createdAt) === old.timestamp && !old.commentIds.includes(c.id)));
    const firstMention = bodyMention && !old?.mentioned;
    const newAssignment = mine && !old?.assigned;
    const event: Activity | undefined = firstMention || incoming.some(c => mentionsLogin(c.body, login))
      ? 'Mentioned you' : incoming.length ? 'Replied to you' : newAssignment ? 'Assigned to you' : undefined;
    const pending = opened === issue.id ? undefined : (previous ? event ?? old?.pending : undefined);
    if (previous && event && pending) changed = true;
    const at = previous && event ? now : old?.at ??
      (Date.parse(newest?.createdAt ?? issue.updatedAt) || Date.parse(issue.createdAt) || now);
    issues[issue.id] = { assigned: mine, mentioned: bodyMention, commentIds, timestamp, pending, at };
    if (mine) assigned++;
    if (issue.hasNewComments && (issue.newCommentsCount ?? 0) > 0) unread++;
    if (pending) newCount++;
    rows.push({
      id: issue.id, number: issue.number, title: issue.title, repo: issue.repoFullName,
      reason: pending ?? (mention ? 'Mentioned you' : reply ? 'Replied to you' : 'Assigned to you'),
      isNew: !!pending, at,
    });
  }
  rows.sort((a,b) => Number(b.isNew) - Number(a.isNew) || b.at - a.at);
  const sequence = (previous?.sequence ?? 0) + Number(changed);
  return { history: { issues, sequence }, summary: { assigned, unread, newCount, rows: rows.slice(0,3), sequence } };
}
