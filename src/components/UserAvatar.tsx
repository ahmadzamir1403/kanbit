import { useState } from 'react';
import type { UserRef } from '../lib/types';
import { useBoardStore } from '../store/boardStore';

export function UserAvatar({ login, url, size = 16 }: {
  login: string; url?: string | null; size?: number;
}) {
  const demo = useBoardStore(s => s.isDemoMode);
  const [failed, setFailed] = useState('');
  const src = url || (demo ? '' : 'https://github.com/' + encodeURIComponent(login) + '.png?size=64');
  const style = { width: size, height: size, fontSize: Math.max(10, size * .5) };
  const classes = 'inline-flex shrink-0 items-center justify-center rounded-full align-middle ring-1 ring-white/10 bg-[var(--accent-subtle)] text-[var(--accent-hover)]';
  return src && failed !== src
    ? <img alt={'@' + login} title={'@' + login} className={classes} style={style}
        loading="lazy" decoding="async" referrerPolicy="no-referrer" src={src} onError={() => setFailed(src)} />
    : <span role="img" aria-label={'@' + login} title={'@' + login} className={classes} style={style}>
        {login.slice(0, 1).toUpperCase()}
      </span>;
}

export function AssigneeFaces({ users }: { users: UserRef[] }) {
  if (!users.length) return null;
  return <span className="inline-flex items-center gap-1">
    {users.slice(0, 2).map(u => <UserAvatar key={u.login} login={u.login} url={u.avatarUrl} />)}
    {users.length > 2 && <span title={users.slice(2).map(u => u.login).join(', ')}>+{users.length - 2}</span>}
  </span>;
}
