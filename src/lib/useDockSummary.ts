import { useEffect, useRef, useReducer } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { useBoardStore } from '../store/boardStore';
import type { TodayItems } from './useTodayItems';
import { collectActivity, type DockHistory } from './dockActivity';
import { isTauriRuntime } from './tauri';

let delivery = Promise.resolve();

function load(key: string): DockHistory | null {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? 'null');
    return value?.issues && typeof value.issues === "object" && Object.values(value.issues as DockHistory["issues"]).every(v => v && Array.isArray(v.commentIds) && Number.isFinite(v.timestamp)) && Number.isSafeInteger(value.sequence) ? value : null;
  } catch { return null; }
}

export function useDockSummary({ attentionItems, workspaceReady, allIssues }: TodayItems, enabled: boolean) {
  const account = useBoardStore(s => s.auth.authenticated ? s.auth.username?.toLowerCase() : null);
  const user = useBoardStore(s => s.snapshot.currentUser?.toLowerCase());
  const opened = useBoardStore(s => s.selectedIssueDetail?.issue.id ?? null);
  const status = useBoardStore(s => s.snapshot.syncStatus);
  const progress = useBoardStore(s => s.repoSyncProgress);
  const sync = progress.active || status.state === 'syncing' ? 'syncing'
    : status.state === 'error' ? 'error'
    : Object.values(progress.byRepo).some(repo => repo.state === 'failed') ? 'warning' : 'idle';
  const active = enabled && isTauriRuntime() && navigator.userAgent.includes('Windows');
  const [activation, activate] = useReducer(n => n + 1, 0);
  const cache = useRef<{
    key: string;
    history: DockHistory | null;
    summary?: ReturnType<typeof collectActivity>['summary'];
    opened?: string | null;
    sent?: string;
  } | undefined>(undefined);

  useEffect(() => {
    if (!active) return;
    const subscription = listen<string>('dock:open', ({ payload }) => {
      const board = useBoardStore.getState();
      if (board.activeView === 'showcase') board.setActiveView('workspace');
      void board.selectIssue(payload).then(() => {
        if (useBoardStore.getState().selectedIssueDetail?.issue.id !== payload) return;
        if (cache.current) cache.current.opened = null;
        activate();
      });
    });
    return () => { void subscription.then(stop => stop()); };
  }, [active]);

  useEffect(() => {
    if (!active) return;
    const login = account && user === account ? account : '';
    const key = 'kanbit:dock-activity:v1:' + login;
    if (cache.current?.key !== key) cache.current = { key, history: login ? load(key) : null };
    const state = cache.current;
    // Keep the last complete set of rows during a partial sync or filter change.
    if (!login || (workspaceReady && sync !== 'syncing')) {
      const justOpened = opened !== state.opened ? opened : null;
      state.opened = opened;
      const { history, summary } = collectActivity(
        login ? attentionItems : [], login, state.history, justOpened, Date.now(),
      );
      state.summary = summary;
      if (login && (allIssues.length || status.lastSyncedAt)) {
        if (JSON.stringify(history) !== JSON.stringify(state.history)) {
          try { localStorage.setItem(key, JSON.stringify(history)); } catch { /* Keep session state. */ }
        }
        state.history = history;
      }
    }
    if (!state.summary) return;
    const data = {
      ...state.summary, account: login, sync,
      synced: status.lastSyncedAt ? Date.parse(status.lastSyncedAt) : null,
    };
    const payload = JSON.stringify(data);
    if (state.sent === payload) return;
    state.sent = payload;
    delivery = delivery.then(() => invoke<void>('update_dock_summary', { summary: data })).catch(error => {
      state.sent = undefined;
      console.error(error);
    });
  }, [active, activation, account, user, opened, attentionItems, workspaceReady, allIssues, sync, status.lastSyncedAt]);
}
