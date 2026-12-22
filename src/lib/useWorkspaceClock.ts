import { useSyncExternalStore } from 'react';

let now = Date.now();
let timer: number | undefined;
const listeners = new Set<() => void>();
function tick() {
  now = Date.now();
  listeners.forEach(fn => fn());
}
function restart() {
  window.clearInterval(timer);
  if (!document.hidden) {
    tick();
    timer = window.setInterval(tick, 30_000);
  }
}
function subscribe(fn: () => void) {
  listeners.add(fn);
  if (listeners.size === 1) {
    document.addEventListener('visibilitychange', restart);
    restart();
  }
  return () => {
    listeners.delete(fn);
    if (!listeners.size) {
      document.removeEventListener('visibilitychange', restart);
      window.clearInterval(timer);
    }
  };
}
export function useWorkspaceClock() {
  return useSyncExternalStore(subscribe, () => now);
}
