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
