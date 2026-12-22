import { useEffect, useRef, useState } from 'react';

const colors = {
  idle: 'var(--status-open)', syncing: 'var(--accent-hover)',
  warning: 'var(--status-warning)', error: 'var(--status-closed)',
};

export function SyncCoreIcon({ state, size = 18 }: { state: keyof typeof colors; size?: number }) {
  const previous = useRef(state);
  const [burst, setBurst] = useState(false);
  useEffect(() => {
    setBurst(previous.current === 'syncing' && state === 'idle');
    previous.current = state;
  }, [state]);

  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" width={size} height={size}
      className="sync-core shrink-0 overflow-visible" data-state={state}
      style={{ color: colors[state] }} fill="none" stroke="currentColor" strokeLinecap="round">
      <g className="orbit" strokeWidth="1.65">
        <circle cx="12" cy="12" r="9.4" strokeDasharray="21 7 24 7.06" strokeDashoffset="3" />
        <path d="M4 4l1.6 1.6M20 20l-1.6-1.6" />
        {state === 'syncing' && <circle cx="12" cy="2.6" r="1" fill="white" />}
      </g>
      <circle className="reticle" cx="12" cy="12" r="6" strokeWidth="1.4" strokeDasharray="6.28 6.286" />
      <path className="crystal" fill="currentColor" stroke="none"
        d={state === 'error' ? 'M12 7l4 5-4 5-4-5Z' : 'M12 7.6l1.4 3 3 1.4-3 1.4-1.4 3-1.4-3-3-1.4 3-1.4Z'} />
      <circle cx="12" cy="12" r=".85" fill="white" stroke="none" />
      {burst && <circle className="burst" cx="12" cy="12" r="10" opacity="0" onAnimationEnd={() => setBurst(false)} />}
    </svg>
  );
}
