import { collectActivity } from '../src/lib/dockActivity.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { activeDependencies, buildBrief, todayReasons, useWorkflow } from '../src/lib/workflow.ts';
import { createInitialMockSnapshot } from '../src/lib/mockData.ts';
const issue = createInitialMockSnapshot().issues[0];
test('dependencies remain blocked until every explicit blocker closes and restore on reopen', () => {
  const a = { ...issue, id:'a', state:'OPEN' as const };
  const b = { ...issue, id:'b', state:'OPEN' as const };
  const deps = {...issue, dependencies:{blocks:[],blockedBy:[a,b]}};
  assert.equal(activeDependencies(deps,undefined,[a,b]).blockedBy.length,2);
  assert.equal(activeDependencies(deps,undefined,[{...a,state:'CLOSED'},b]).blockedBy.length,1);
  assert.equal(activeDependencies(deps,undefined,[{...a,state:'CLOSED'},{...b,state:'CLOSED'}]).blockedBy.length,0);
  assert.equal(activeDependencies(deps,undefined,[a,{...b,state:'CLOSED'}]).blockedBy.length,1);
  assert.equal(activeDependencies({...deps,dependencies:{blocks:[],blockedBy:[]}}, {dependencies:deps.dependencies,comments:[],linkedPrs:[],subIssues:[]}, [a,b]).blockedBy.length,0);
});
test('AI brief only contains selected public comments and redacts credentials', () => {
  useWorkflow.getState().updatePrivate(issue.id,{note:'private-sentinel'});
  const brief=buildBrief({...issue,body:'- [ ] Ship it\nghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ'}, {dependencies:{blocks:[],blockedBy:[]}, linkedPrs:[],subIssues:[],comments:[{id:'yes',authorLogin:'me',body:'included',createdAt:'2026-12-01',updatedAt:'2026-12-01'},{id:'no',authorLogin:'me',body:'excluded-sentinel',createdAt:'2026-12-01',updatedAt:'2026-12-01'}]}, ['yes']);
  assert.match(brief,/included/);assert.match(brief,/Ship it/);assert.match(brief,/REDACTED/);
  assert.doesNotMatch(brief,/private-sentinel|excluded-sentinel|ghp_ABC/);
});
test('snoozing does not suppress an independent overdue reminder',()=>{
  const now=Date.parse('2026-12-18T08:00:00Z');
  const reasons=todayReasons(issue,undefined,{snoozeUntil:'2026-12-19T08:00:00Z',reminderAt:'2026-12-17T08:00:00Z'},'Todo','me',now);
  assert.deepEqual(reasons.map(r=>r.kind),['reminder']);
});
test('range selection stays within supplied column order and toggles individually',()=>{
  const wf=useWorkflow.getState();wf.clear();wf.toggle('b',false,['a','b','c','d']);wf.toggle('d',true,['a','b','c','d']);
  assert.deepEqual(useWorkflow.getState().selected,['b','c','d']);wf.toggle('c',false,['a','b','c','d']);assert.deepEqual(useWorkflow.getState().selected,['b','d']);wf.clear();
});
test('moved-issue migration keeps local follow-ups and can drop stale remote context',()=>{
  const wf=useWorkflow.getState();
  const context={dependencies:{blocks:[],blockedBy:[]},comments:[],linkedPrs:[],subIssues:[]};
  useWorkflow.setState({privateFields:{'move-old':{note:'keep me'}},contexts:{'move-old':context},selected:['move-old'],anchor:'move-old',briefIds:['move-old']});
  wf.migrateIssueId('move-old','move-new',{migrateRemoteContext:false});
  let state=useWorkflow.getState();
  assert.equal(state.privateFields['move-new'].note,'keep me');
  assert.equal(state.privateFields['move-old'],undefined);
  assert.equal(state.contexts['move-old'],undefined);
  assert.equal(state.contexts['move-new'],undefined);
  assert.deepEqual(state.selected,['move-new']);
  assert.deepEqual(state.briefIds,['move-new']);
  assert.equal(state.anchor,'move-new');

  // Same-owner transfers that change node IDs keep remote context (comments/relations move with the issue).
  useWorkflow.setState({contexts:{'same-old':context}});
  wf.migrateIssueId('same-old','same-new');
  state=useWorkflow.getState();
  assert.ok(state.contexts['same-new']);
  assert.equal(state.contexts['same-old'],undefined);
  useWorkflow.setState({privateFields:{},contexts:{},selected:[],anchor:null,briefIds:[]});
});

test('Today requires personal involvement before showing activity', () => {
  const other = {
    ...issue, authorLogin: 'alex', assignees: [], isPinned: false,
    body: 'Ask @me-too, @me/team or email someone@me.org',
    hasNewComments: true, newCommentsCount: 2, updatedAt: '2025-01-01',
    linkedPrs: [{ ...issue.linkedPrs[0], state: 'MERGED' as const }],
  };
  const reasons = (patch: Partial<typeof issue>, login: string | null = 'me') =>
    todayReasons({ ...other, ...patch }, undefined, undefined, 'In progress', login)
      .map((reason) => reason.kind);
  assert.deepEqual(reasons({}), []);
  assert.deepEqual(reasons({}, null), []);
  assert.deepEqual(reasons({ state: 'CLOSED', isPinned: true }), []);
  assert.ok(reasons({ authorLogin: 'ME' }).includes('created'));
  assert.ok(reasons({ assignees: [{ login: 'Me' }] }).includes('assigned'));
  assert.ok(reasons({ isPinned: true }).includes('pinned'));
  assert.ok(reasons({ body: 'Please check, @Me.' }).includes('mention'));
});

test('Today recognizes direct mentions and replies in a discussion I joined', () => {
  const other = { ...issue, authorLogin: 'alex', assignees: [], body: '', isPinned: false };
  const comment = (authorLogin: string, body: string, createdAt: string) =>
    ({ id: createdAt, authorLogin, body, createdAt, updatedAt: createdAt });
  const mine = comment('ME', 'Question', '2026-01-01');
  const reply = comment('alex', 'Answer', '2026-01-02');
  const kinds = (comments: typeof mine[], reviewedAt?: string) =>
    todayReasons(other, {
      comments, dependencies: { blocks: [], blockedBy: [] }, linkedPrs: [], subIssues: [],
    }, { reviewedAt }, 'Todo', 'me').map((r) => r.kind);
  assert.deepEqual(kinds([reply]), []);
  assert.deepEqual(kinds([mine]), []);
  assert.deepEqual(kinds([mine, reply]), ['reply']);
  assert.deepEqual(kinds([mine, reply], '2026-01-03'), []);
  assert.deepEqual(kinds([{ ...reply, body: '(@ME)' }]), ['mention']);
});

const activityItem = (id: string, assigned = false, body = '', texts: string[] = []) => {
  const candidate = {
    ...issue, id, number: 12, state: 'OPEN' as const, title: 'Sample',
    authorLogin: 'other', assignees: assigned ? [{ login: 'Me' }] : [],
    isHidden: false, body, isPinned: true, hasNewComments: true, newCommentsCount: 1,
  };
  const comments = texts.map((body, i) => ({
    id: String(i), body, authorLogin: 'other', createdAt: new Date(1000 * (i+1)).toISOString(), updatedAt: '',
  }));
  const reasons = todayReasons(candidate, {
    dependencies: { blocks: [], blockedBy: [] }, linkedPrs: [], subIssues: [], comments,
  }, undefined, '', 'me');
  return { issue: candidate, comments, reasons, columnName: '' };
};

test('island filters unrelated pins, counts personal unread and starts silently', () => {
  const items = [activityItem('pin'), activityItem('other', false, '@me-too'),
    activityItem('assignment', true), activityItem('mention', false, '@ME')];
  const first = collectActivity(items, 'me', null, null, 10);
  assert.equal(first.summary.newCount, 0);
  assert.equal(first.summary.unread, 2);
  assert.equal(first.summary.assigned, 1);
  assert.deepEqual(first.summary.rows.map(r => r.id), ['assignment', 'mention']);
});

test('one alert per batch, saved across restarts and cleared separately', () => {
  const baseline = collectActivity([], 'me', null, null, 10);
  const items = [activityItem('a', true), activityItem('b', false, '@me'),
    activityItem('c', true), activityItem('d', true)];
  const batch = collectActivity(items, 'me', baseline.history, null, 20);
  assert.equal(batch.summary.sequence, 1);
  assert.equal(batch.summary.newCount, 4);
  assert.equal(batch.summary.rows.length, 3);
  const again = collectActivity(items, 'me', JSON.parse(JSON.stringify(batch.history)), 'a', 30);
  assert.equal(again.summary.sequence, 1);
  assert.equal(again.summary.newCount, 3);
  assert.ok(again.summary.rows.every(r => r.isNew && r.id !== 'a'));
});

test('an older issue alerts for a new assignment, mention, and later replies', () => {
  let state = collectActivity([activityItem('a', false, '@me')], 'me', null, null, 1);
  const assigned = activityItem('a', true, '@me');
  state = collectActivity([assigned], 'me', state.history, null, 2);
  assert.equal(state.summary.rows[0].reason, 'Assigned to you');
  assert.equal(state.summary.newCount, 1);
  const mentioned = activityItem('a', true, '@me', ['@me question']);
  state = collectActivity([mentioned], 'me', state.history, null, 3);
  assert.equal(state.summary.rows[0].reason, 'Mentioned you');
  state = collectActivity([mentioned], 'me', state.history, 'a', 4);
  assert.equal(state.summary.newCount, 0);
  const reply = activityItem('a', true, '@me', ['@me question', 'Following up']);
  state = collectActivity([reply], 'me', state.history, null, 5);
  assert.equal(state.summary.rows[0].reason, 'Replied to you');
  assert.equal(state.summary.sequence, 3);
  assert.equal(collectActivity([reply], 'me', state.history, null, 6).summary.sequence, 3);
});

test('participated thread triggers reply in Today and dock without @tag or own comment in last 3', () => {
  const other = { ...issue, id: 'thread-1', authorLogin: 'alex', assignees: [], body: 'No tag here', isPinned: false };
  const trailingComments = [
    { id: 'c4', authorLogin: 'bob', body: 'msg 4', createdAt: '2026-01-04T00:00:00Z', updatedAt: '2026-01-04T00:00:00Z' },
    { id: 'c5', authorLogin: 'carol', body: 'msg 5', createdAt: '2026-01-05T00:00:00Z', updatedAt: '2026-01-05T00:00:00Z' },
    { id: 'c6', authorLogin: 'alex', body: 'latest reply', createdAt: '2026-01-06T00:00:00Z', updatedAt: '2026-01-06T00:00:00Z' },
  ];
  const ctx = {
    comments: trailingComments,
    dependencies: { blocks: [], blockedBy: [] },
    linkedPrs: [],
    subIssues: [],
  };
  const now = Date.parse('2026-01-07T00:00:00Z');
  // Without participation flag, unrelated trailing comments do not qualify.
  assert.deepEqual(todayReasons(other, ctx, undefined, 'Todo', 'me', now, false), []);
  // With participation flag, latest reply surfaces as 'reply' in Today and dock activity.
  const reasons = todayReasons(other, ctx, undefined, 'Todo', 'me', now, true);
  assert.deepEqual(reasons.map((r) => r.kind), ['reply']);
  assert.equal(reasons[0].label, 'Reply from @alex');

  const baseline = collectActivity([], 'me', null, null, 10);
  const docked = collectActivity(
    [{ issue: { ...other, isHidden: false }, comments: trailingComments, reasons, columnName: 'Todo' }],
    'me',
    baseline.history,
    null,
    20,
  );
  assert.equal(docked.summary.newCount, 1);
  assert.equal(docked.summary.rows[0].reason, 'Replied to you');
});
