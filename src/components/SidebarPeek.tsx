import { useDndContext } from '@dnd-kit/core';
﻿import { useEffect, useRef, useState } from 'react';
import { Sidebar } from './Sidebar';
import { useWorkspaceDnd } from './WorkspaceDnd';
import { useBoardStore } from '../store/boardStore';

export function SidebarPeek({ todayCount }: { todayCount: number }) {
  const [visible, setVisible] = useState(false);
  const { measureDroppableContainers } = useDndContext();
  useEffect(() => {
    measureDroppableContainers([]);
  }, [visible, measureDroppableContainers]);
  const root = useRef<HTMLDivElement>(null);
  const { isExternalDrag } = useWorkspaceDnd();
  const blocked = useBoardStore(s => s.isSettingsModalOpen || s.isCommandPaletteOpen || s.isCreateModalOpen || s.previewIdle) || isExternalDrag;
  useEffect(() => {
    if (blocked) { setVisible(false); return; }
    let timer: number | undefined;
    let desired = visible;
    function move(e: PointerEvent) {
      if (e.pointerType === 'touch') return;
      const inside = visible ? e.clientX <= (root.current?.offsetWidth ?? 264)
        : e.clientX <= 12 && e.clientY > 52;
      if (inside === desired) return;
      desired = inside;
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        if (!inside && root.current?.querySelector(':focus-visible')) {
          desired = true;
          return;
        }
        setVisible(inside);
      }, inside ? 80 : 240);
    }
    function close() {
      window.clearTimeout(timer);
      desired = false;
      setVisible(false);
    }
    function escape(e: KeyboardEvent) {
      if (e.key === 'Escape' && visible) { e.stopImmediatePropagation(); close(); }
    }
    window.addEventListener('pointermove', move, true);
    window.addEventListener('keydown', escape, true);
    window.addEventListener('blur', close);
    document.documentElement.addEventListener('pointerleave', close);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('pointermove', move, true);
      window.removeEventListener('keydown', escape, true);
      window.removeEventListener('blur', close);
      document.documentElement.removeEventListener('pointerleave', close);
    };
  }, [blocked, visible]);
  return <div ref={root}
    onTransitionEnd={e => {
      if (e.target === e.currentTarget) measureDroppableContainers([]);
    }} inert={!visible} data-testid="sidebar-peek"
    className={'fixed inset-y-0 left-0 z-40 shadow-2xl transition-[transform,translate,visibility] duration-200 motion-reduce:transition-none ' +
      (visible ? 'translate-x-0' : 'invisible pointer-events-none -translate-x-full shadow-none')}>
    {visible && <Sidebar isOverlay todayCount={todayCount} onCloseOverlay={() => setVisible(false)} />}
  </div>;
}
