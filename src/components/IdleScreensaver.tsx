import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { useBoardStore } from '../store/boardStore';
import { useWorkspaceDnd } from './WorkspaceDnd';

import { CatChase, LOOP_MS } from './CatChase';

function Animation({ preview }: { preview: boolean }) {
  const [phase, setPhase] = useState(0);
  const [now, setNow] = useState(() => new Date());
  const count = useBoardStore(
    (s) => s.snapshot.issues.filter((i) => i.state === 'OPEN').length,
  );
  useEffect(() => {
    const clock = window.setInterval(() => { if (!document.hidden) setNow(new Date()); }, 10000);
    const reduced = matchMedia('(prefers-reduced-motion: reduce)');
    let frame: number;
    let start = performance.now();
    function animate(now: number) {
      setPhase((Math.max(0, now - start) % LOOP_MS) / 1000);
      frame = requestAnimationFrame(animate);
    }
    function restart() {
      cancelAnimationFrame(frame);
      start = performance.now();
      setPhase(0);
      if (!document.hidden && !reduced.matches) frame = requestAnimationFrame(animate);
    }
    restart();
    document.addEventListener("visibilitychange", restart);
    reduced.addEventListener('change', restart);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener("visibilitychange", restart);
      reduced.removeEventListener('change', restart);
      window.clearInterval(clock);
    };
  }, []);
  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Idle animation"
      className="fixed inset-0 z-[9999] flex cursor-none flex-col items-center justify-center gap-6 bg-[var(--bg-canvas)] font-mono text-[var(--text-muted)]"
    >
      <div className="tracking-[0.5em] text-[var(--text-primary)]">KANBIT</div>
      <CatChase t={phase} />
      {preview && <div className="absolute bottom-6 text-xs">Click or press a key to exit</div>}
      <div className="text-sm tabular-nums">
        {now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} /{' '}
        {count} open
      </div>
    </div>,
    document.body,
  );
}

export function IdleScreensaver() {
  const minutes = useBoardStore((s) => s.idleMinutes);
  const preview = useBoardStore((s) => s.previewIdle);
  const dragging = Boolean(useWorkspaceDnd().activeIssueId);
  const [idle, setIdle] = useState(false);
  const active = idle || preview;
  useEffect(() => {
    let timer: number;
    let last = performance.now();
    const timeout = minutes * 60000;
    function check() {
      const remaining = timeout - (performance.now() - last);
      if (remaining > 0) timer = window.setTimeout(check, remaining);
      else setIdle(true);
    }
    if (!active && timeout && !dragging)
      timer = window.setTimeout(check, timeout);
    function wake(e: Event) {
      last = performance.now();
      if (!active) return;
      e.stopImmediatePropagation();
      if (e.cancelable) e.preventDefault();
      setIdle(false);
      useBoardStore.setState({ previewIdle: false });
    }
    const events = preview ? ['keydown', 'click'] : [
      'keydown',
      'pointermove',
      'pointerdown',
      'wheel',
      'touchstart',
    ];
    events.forEach((type) =>
      window.addEventListener(type, wake, { capture: true, passive: !active }),
    );
    return () => {
      window.clearTimeout(timer);
      events.forEach((type) => window.removeEventListener(type, wake, true));
    };
  }, [minutes, dragging, active, preview]);
  return active ? <Animation preview={preview} /> : null;
}
