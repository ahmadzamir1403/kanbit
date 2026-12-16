import { useEffect, useId, useRef, useState, type ComponentProps } from 'react';
import { listRepoCollaborators } from '../lib/tauri';
import { useBoardStore } from '../store/boardStore';

type Props = Omit<ComponentProps<'textarea'>, 'onChange'> & {
  repoFullName?: string;
  onValueChange: (value: string) => void;
};

/** Shared editor behavior for issue descriptions and comments. */
export function MarkdownTextarea({
  repoFullName,
  onValueChange,
  ref,
  onPaste,
  onKeyDown,
  ...props
}: Props) {
  const localRef = useRef<HTMLTextAreaElement | null>(null);
  const snapshot = useBoardStore((s) => s.snapshot);
  const detail = useBoardStore((s) => s.selectedIssueDetail);
  const [collaborators, setCollaborators] = useState<string[]>([]);
  const [query, setQuery] = useState<{
    start: number;
    end: number;
    text: string;
  } | null>(null);
  const [active, setActive] = useState(0);
  const listId = useId();
  useEffect(() => {
    setCollaborators([]);
    if (!repoFullName) return;
    let cancelled = false;
    void listRepoCollaborators(repoFullName)
      .then((users) => {
        if (!cancelled) setCollaborators(users.map((u) => u.login));
      })
      .catch(() => {
        /* Cached participants remain available offline or without permission. */
      });
    return () => {
      cancelled = true;
    };
  }, [repoFullName]);
  const users = new Set(collaborators);
  if (snapshot.currentUser) users.add(snapshot.currentUser);
  for (const issue of snapshot.issues.filter(
    (i) => i.repoFullName === repoFullName,
  )) {
    if (issue.authorLogin) users.add(issue.authorLogin);
    issue.assignees.forEach((a) => users.add(a.login));
  }
  if (detail && detail.issue.repoFullName === repoFullName) {
    if (detail.issue.authorLogin) users.add(detail.issue.authorLogin);
    detail.issue.assignees.forEach((a) => users.add(a.login));
    detail.comments.forEach((c) => users.add(c.authorLogin));
  }
  const matches = query
    ? [...users]
        .sort()
        .filter((u) => u.toLowerCase().includes(query.text.toLowerCase()))
        .slice(0, 8)
    : [];
  const inspect = (el: HTMLTextAreaElement) => {
    const cursor = el.selectionStart;
    const match = /(?:^|[\s(])@([a-zA-Z0-9-]*)$/.exec(
      el.value.slice(0, cursor),
    );
    setQuery(
      match
        ? { start: cursor - match[1].length - 1, end: cursor, text: match[1] }
        : null,
    );
    setActive(0);
  };
  const insert = (text: string, start: number, end: number) => {
    const el = localRef.current;
    const value = String(props.value ?? '');
    onValueChange(value.slice(0, start) + text + value.slice(end));
    setQuery(null);
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(start + text.length, start + text.length);
    });
  };
  const choose = (login: string) => {
    if (query) insert(`@${login} `, query.start, query.end);
  };
  return (
    <div className="relative min-w-0">
      <textarea
        {...props}
        ref={(el) => {
          localRef.current = el;
          if (typeof ref === 'function') ref(el);
          else if (ref) ref.current = el;
        }}
        onChange={(e) => {
          onValueChange(e.target.value);
          inspect(e.target);
        }}
        onClick={(e) => inspect(e.currentTarget)}
        onKeyUp={(e) => {
          if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key))
            inspect(e.currentTarget);
        }}
        onBlur={() => setQuery(null)}
        aria-controls={matches.length ? listId : undefined}
        aria-activedescendant={
          matches.length ? `${listId}-${active}` : undefined
        }
        onPaste={(e) => {
          onPaste?.(e);
          if (e.defaultPrevented) return;
          const text = e.clipboardData.getData('text/plain');
          if (/^https?:\/\/\S+$/i.test(text.trim())) {
            e.preventDefault();
            const el = e.currentTarget;
            const prefix =
              el.selectionStart > 0 &&
              !/\s/.test(el.value[el.selectionStart - 1])
                ? ' '
                : '';
            insert(
              prefix + text.trim() + ' ',
              el.selectionStart,
              el.selectionEnd,
            );
          }
        }}
        onKeyDown={(e) => {
          if (query && e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            setQuery(null);
            return;
          }
          if (matches.length) {
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault();
              setActive(
                (i) =>
                  (Math.min(i, matches.length - 1) +
                    (e.key === 'ArrowDown' ? 1 : -1) +
                    matches.length) %
                  matches.length,
              );
              return;
            }
            if (e.key === 'Enter' || e.key === 'Tab') {
              e.preventDefault();
              choose(matches[active] ?? matches[0]);
              return;
            }
          }
          onKeyDown?.(e);
        }}
      />
      {query && (
        <div
          id={listId}
          role="listbox"
          aria-label="Mention someone"
          className="absolute bottom-full left-0 z-30 mb-2 max-h-64 w-64 max-w-full overflow-y-auto rounded-lg border border-[var(--border-strong)] bg-[var(--bg-inspector)] p-1.5 shadow-[0_8px_32px_rgba(0,0,0,0.55)]"
        >
          {matches.length ? (
            matches.map((login, i) => (
              <button
                key={login}
                id={`${listId}-${i}`}
                type="button"
                role="option"
                aria-selected={i === active}
                onMouseDown={(e) => {
                  e.preventDefault();
                  choose(login);
                }}
                className={`block min-h-[36px] w-full truncate rounded-md px-3 py-2 text-left text-[13px] leading-[20px] text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] ${i === active ? 'bg-[var(--bg-surface-active)]' : ''}`}
              >
                @{login}
              </button>
            ))
          ) : (
            <p className="px-3 py-2 text-xs text-[var(--text-muted)]">
              No matching people
            </p>
          )}
        </div>
      )}
    </div>
  );
}
