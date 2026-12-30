import { PrReadinessBadge, PullRequestActions } from './PullRequestActions';
import { UserAvatar } from './UserAvatar';
import { PrivateIssueFields } from './Workflow';
import { useWorkflow } from '../lib/workflow';
import { MarkdownTextarea } from './MarkdownTextarea';
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type ClipboardEvent,
  type DragEvent,
  type FormEvent,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import {
  ArrowRightLeft,
  Check,
  CheckCircle2,
  Circle,
  CircleDot,
  ExternalLink,
  Eye,
  EyeOff,
  GitMerge,
  GitPullRequest,
  GitPullRequestClosed,
  GitPullRequestDraft,
  Globe,
  ImagePlus,
  Link2,
  Loader2,
  Maximize2,
  Minimize2,
  Pencil,
  Pin,
  PinOff,
  Plus,
  RefreshCw,
  Send,
  Sparkles,
  X,
} from 'lucide-react';
import { appendImage, fileToImageUpload } from '../lib/markdown';
import { uploadIssueImage } from '../lib/tauri';
import type { IssueState, LinkedPr } from '../lib/types';
import { extractErrorMessage, useBoardStore } from '../store/boardStore';
import { MarkdownContent } from './MarkdownContent';

function formatRelativeTime(iso: string): string {
  const diffMs = Date.now() - new Date(iso).getTime();
  if (Number.isNaN(diffMs) || diffMs < 0) return 'just now';
  const mins = Math.floor(diffMs / 60_000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return `${Math.floor(hrs / 24)}d ago`;
}

function normalizeHex(color: string): string {
  const cleaned = color.replace(/^#/, '').trim();
  if (/^[0-9a-fA-F]{6}$/.test(cleaned) || /^[0-9a-fA-F]{3}$/.test(cleaned)) {
    return `#${cleaned}`;
  }
  return '#8490a0';
}

function getPrVisual(state: LinkedPr['state']) {
  switch (state) {
    case 'MERGED':
      return {
        icon: GitMerge,
        colorClass: 'text-[var(--status-merged)]',
        label: 'Merged',
      };
    case 'DRAFT':
      return {
        icon: GitPullRequestDraft,
        colorClass: 'text-[var(--status-draft)]',
        label: 'Draft',
      };
    case 'CLOSED':
      return {
        icon: GitPullRequestClosed,
        colorClass: 'text-[var(--status-closed)]',
        label: 'Closed',
      };
    case 'OPEN':
    default:
      return {
        icon: GitPullRequest,
        colorClass: 'text-[var(--status-open)]',
        label: 'Open',
      };
  }
}

function extractFirstImageFile(files: FileList | null | undefined): File | null {
  if (!files || files.length === 0) return null;
  for (let i = 0; i < files.length; i += 1) {
    const file = files[i];
    if (
      file.type.startsWith('image/') ||
      /\.(png|jpe?g|webp|gif)$/i.test(file.name)
    ) {
      return file;
    }
  }
  return null;
}

export function IssueInspector() {
  const snapshot = useBoardStore((s) => s.snapshot);
  const selectedIssueId = useBoardStore((s) => s.selectedIssueId);
  const selectedIssueDetail = useBoardStore((s) => s.selectedIssueDetail);
  const isLoadingDetail = useBoardStore((s) => s.isLoadingDetail);
  const inspectorWidth = useBoardStore((s) => s.inspectorWidth);
  const setInspectorWidth = useBoardStore((s) => s.setInspectorWidth);
  const selectIssue = useBoardStore((s) => s.selectIssue);
  const moveIssue = useBoardStore((s) => s.moveIssue);
  const pinIssue = useBoardStore((s) => s.pinIssue);
  const unpinIssue = useBoardStore((s) => s.unpinIssue);
  const hideIssue = useBoardStore((s) => s.hideIssue);
  const unhideIssue = useBoardStore((s) => s.unhideIssue);
  const updateIssue = useBoardStore((s) => s.updateIssue);
  const requestCloseIssue = useBoardStore((s) => s.requestCloseIssue);
  const addComment = useBoardStore((s) => s.addComment);
  const updateComment = useBoardStore((s) => s.updateComment);
  const refreshSelectedIssueDetail = useBoardStore(
    (s) => s.refreshSelectedIssueDetail,
  );
  const pushToast = useBoardStore((s) => s.pushToast);

  const [expanded, setExpanded] = useState(false);
  const [isNarrow, setIsNarrow] = useState<boolean>(
    () => typeof window !== 'undefined' && window.innerWidth < 1100,
  );
  const endResize = useRef<() => void>(() => {});
  useEffect(() => () => endResize.current(), [selectedIssueId]);
  const [isResizing, setIsResizing] = useState(false);

  useEffect(() => {
    const handleResize = () => {
      setIsNarrow(window.innerWidth < 1100);
    };
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  const issue = useMemo(() => {
    if (!selectedIssueId) return null;
    if (selectedIssueDetail && selectedIssueDetail.issue.id === selectedIssueId) {
      return selectedIssueDetail.issue;
    }
    return snapshot.issues.find((i) => i.id === selectedIssueId) ?? null;
  }, [selectedIssueId, selectedIssueDetail, snapshot.issues]);

  const comments = useMemo(() => {
    if (!selectedIssueId) return [];
    if (selectedIssueDetail && selectedIssueDetail.issue.id === selectedIssueId) {
      return selectedIssueDetail.comments;
    }
    return [];
  }, [selectedIssueId, selectedIssueDetail]);

  const sortedColumns = useMemo(
    () => [...snapshot.columns].sort((a, b) => a.position - b.position),
    [snapshot.columns],
  );

  // Title editing state
  const [isEditingTitle, setIsEditingTitle] = useState(false);
  const [draftTitle, setDraftTitle] = useState('');

  // Body editor state
  const [bodyMode, setBodyMode] = useState<'preview' | 'edit'>('preview');
  const [draftBody, setDraftBody] = useState('');
  const [isSavingBody, setIsSavingBody] = useState(false);
  const [isUploadingBodyImage, setIsUploadingBodyImage] = useState(false);
  const [isDraggingBodyImage, setIsDraggingBodyImage] = useState(false);
  const bodyTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const bodyFileInputRef = useRef<HTMLInputElement | null>(null);

  // Comment image upload state
  const [isUploadingCommentImage, setIsUploadingCommentImage] = useState(false);
  const [isDraggingCommentImage, setIsDraggingCommentImage] = useState(false);
  const commentTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const commentFileInputRef = useRef<HTMLInputElement | null>(null);

  const [showAssigneeInput, setShowAssigneeInput] = useState(false);
  const [showLabelInput, setShowLabelInput] = useState(false);

  // Labels & assignees inline inputs
  const [newLabelName, setNewLabelName] = useState('');
  const [newAssigneeLogin, setNewAssigneeLogin] = useState('');

  // Local interactive override for sub-issues that may not exist as top-level snapshot items
  const [subIssueOverrides, setSubIssueOverrides] = useState<Record<string, IssueState>>({});

  // Comment composer state
  const [commentBody, setCommentBody] = useState('');
  const [isSubmittingComment, setIsSubmittingComment] = useState(false);
  const [isRefreshingComments, setIsRefreshingComments] = useState(false);
  const [editingCommentId, setEditingCommentId] = useState<string | null>(null);
  const [editingCommentBody, setEditingCommentBody] = useState('');
  const [isSavingCommentEdit, setIsSavingCommentEdit] = useState(false);
  const [isUploadingCommentEditImage, setIsUploadingCommentEditImage] = useState(false);
  const [isDraggingCommentEditImage, setIsDraggingCommentEditImage] = useState(false);
  const commentEditTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const commentEditFileInputRef = useRef<HTMLInputElement | null>(null);
  const [copiedLink, setCopiedLink] = useState(false);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    setExpanded(false);
    if (!issue) return;
    setIsEditingTitle(false);
    setDraftTitle(issue.title);
    setBodyMode('preview');
    setDraftBody(issue.body);
    setNewLabelName('');
    setNewAssigneeLogin('');
    setShowLabelInput(false);
    setShowAssigneeInput(false);
    setCommentBody('');
    setEditingCommentId(null);
    setEditingCommentBody('');
    setIsSavingCommentEdit(false);
    setCopiedLink(false);
  }, [issue?.id]);

  useEffect(() => {
    if (!selectedIssueId) return;
    const handleKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape' || event.target === window || document.querySelector('[aria-modal=true]')) return;
      if (useBoardStore.getState().isClosedDrawerOpen) return;
      const wf = useWorkflow.getState();
      if (wf.briefIds.length > 0 || wf.transferIssueId !== null || wf.contextMenu !== null) {
        return;
      }
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT')
      ) {
        return;
      }
      if (expanded) setExpanded(false);
      else void selectIssue(null);
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [selectedIssueId, selectIssue, expanded]);

  const knownLabels = useMemo(() => {
    const names = new Set<string>();
    for (const item of snapshot.issues) {
      for (const lbl of item.labels) {
        if (!lbl.name.startsWith('status:')) {
          names.add(lbl.name);
        }
      }
    }
    return Array.from(names).sort();
  }, [snapshot.issues]);

  const knownUsers = useMemo(() => {
    const logins = new Set<string>();
    if (snapshot.currentUser) logins.add(snapshot.currentUser);
    for (const item of snapshot.issues) {
      if (item.authorLogin) logins.add(item.authorLogin);
      for (const user of item.assignees) {
        logins.add(user.login);
      }
    }
    return Array.from(logins).sort();
  }, [snapshot.issues, snapshot.currentUser]);

  if (!selectedIssueId || !issue) return null;

  const visibleLabels = issue.labels.filter((l) => !l.name.startsWith('status:'));
  const statusLabels = issue.labels.filter((l) => l.name.startsWith('status:'));

  const handleSaveTitle = async () => {
    const trimmed = draftTitle.trim();
    setIsEditingTitle(false);
    if (!trimmed || trimmed === issue.title) {
      setDraftTitle(issue.title);
      return;
    }
    await updateIssue(issue.id, { title: trimmed });
  };

  const handleTitleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      void handleSaveTitle();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      setDraftTitle(issue.title);
      setIsEditingTitle(false);
    }
  };

  const handleSaveBody = async () => {
    setIsSavingBody(true);
    await updateIssue(issue.id, { body: draftBody });
    setIsSavingBody(false);
    setBodyMode('preview');
  };

  const handleAddLabel = async (labelToAdd: string) => {
    const normalized = labelToAdd.trim();
    if (!normalized) return;
    if (issue.labels.some((l) => l.name.toLowerCase() === normalized.toLowerCase())) {
      setNewLabelName('');
      return;
    }
    const nextNames = [...issue.labels.map((l) => l.name), normalized];
    setNewLabelName('');
    await updateIssue(issue.id, { labels: nextNames });
  };

  const handleRemoveLabel = async (labelName: string) => {
    const nextNames = [
      ...statusLabels.map((l) => l.name),
      ...visibleLabels.filter((l) => l.name !== labelName).map((l) => l.name),
    ];
    await updateIssue(issue.id, { labels: nextNames });
  };

  const handleAddAssignee = async (loginRaw: string) => {
    const login = loginRaw.replace(/^@/, '').trim();
    if (!login) return;
    if (issue.assignees.some((a) => a.login.toLowerCase() === login.toLowerCase())) {
      setNewAssigneeLogin('');
      return;
    }
    const nextAssignees = [...issue.assignees.map((a) => a.login), login];
    setNewAssigneeLogin('');
    await updateIssue(issue.id, { assignees: nextAssignees });
  };

  const handleRemoveAssignee = async (login: string) => {
    const nextAssignees = issue.assignees
      .filter((a) => a.login !== login)
      .map((a) => a.login);
    await updateIssue(issue.id, { assignees: nextAssignees });
  };

  const handleToggleSubIssue = (subId: string, currentState: IssueState) => {
    const nextState: IssueState = currentState === 'CLOSED' ? 'OPEN' : 'CLOSED';
    const existsInSnapshot = snapshot.issues.some((i) => i.id === subId);
    if (existsInSnapshot) {
      void updateIssue(subId, { state: nextState }).then(updated => {
        if (updated) setSubIssueOverrides(prev => ({ ...prev, [subId]: nextState }));
      });
    }
  };

  const handleSubmitComment = async (event?: FormEvent) => {
    event?.preventDefault();
    const trimmed = commentBody.trim();
    if (!trimmed || isSubmittingComment || isUploadingCommentImage) return;
    setIsSubmittingComment(true);
    const created = await addComment(issue.id, trimmed);
    setIsSubmittingComment(false);
    if (created) {
      setCommentBody('');
    }
  };

  const handleStartEditComment = (commentId: string, body: string) => {
    setEditingCommentId(commentId);
    setEditingCommentBody(body);
  };

  const handleCancelEditComment = () => {
    setEditingCommentId(null);
    setEditingCommentBody('');
  };

  const handleSaveCommentEdit = async () => {
    if (!editingCommentId || isSavingCommentEdit || isUploadingCommentEditImage) return;
    const trimmed = editingCommentBody.trim();
    if (!trimmed) return;
    setIsSavingCommentEdit(true);
    const updated = await updateComment(issue.id, editingCommentId, trimmed);
    setIsSavingCommentEdit(false);
    if (updated) {
      setEditingCommentId(null);
      setEditingCommentBody('');
    }
  };

  const handleRefreshComments = async () => {
    if (isRefreshingComments) return;
    setIsRefreshingComments(true);
    try {
      await refreshSelectedIssueDetail();
    } finally {
      setIsRefreshingComments(false);
    }
  };

  const handleUploadImage = async (
    file: File | null,
    target: 'body' | 'comment' | 'commentEdit',
  ) => {
    if (!file) return;
    const editor =
      target === 'body'
        ? bodyTextareaRef.current
        : target === 'comment'
          ? commentTextareaRef.current
          : commentEditTextareaRef.current;
    if (!editor) return;
    if (target === 'body' && isUploadingBodyImage) return;
    if (target === 'comment' && isUploadingCommentImage) return;
    if (target === 'commentEdit' && isUploadingCommentEditImage) return;

    if (target === 'body') {
      setIsUploadingBodyImage(true);
    } else if (target === 'comment') {
      setIsUploadingCommentImage(true);
    } else {
      setIsUploadingCommentEditImage(true);
    }

    try {
      const prepared = await fileToImageUpload(file);
      const url = await uploadIssueImage(
        issue.repoFullName,
        prepared.filename,
        prepared.dataBase64,
      );
      if (!editor.isConnected || useBoardStore.getState().selectedIssueId !== issue.id) return;
      const setter =
        target === 'body'
          ? setDraftBody
          : target === 'comment'
            ? setCommentBody
            : setEditingCommentBody;
      appendImage(editor, prepared.filename, url, setter);
    } catch (err) {
      pushToast({
        kind: 'error',
        title: 'Image upload failed',
        message: extractErrorMessage(err, 'Unable to upload image to GitHub'),
      });
    } finally {
      if (target === 'body') {
        setIsUploadingBodyImage(false);
      } else if (target === 'comment') {
        setIsUploadingCommentImage(false);
      } else {
        setIsUploadingCommentEditImage(false);
      }
    }
  };

  const handleTextareaPaste = (
    event: ClipboardEvent<HTMLTextAreaElement>,
    target: 'body' | 'comment' | 'commentEdit',
  ) => {
    const file = extractFirstImageFile(event.clipboardData?.files);
    if (!file) return;
    event.preventDefault();
    void handleUploadImage(file, target);
  };

  const handleTextareaDrop = (
    event: DragEvent<HTMLTextAreaElement>,
    target: 'body' | 'comment' | 'commentEdit',
  ) => {
    const file = extractFirstImageFile(event.dataTransfer?.files);
    if (target === 'body') setIsDraggingBodyImage(false);
    if (target === 'comment') setIsDraggingCommentImage(false);
    if (target === 'commentEdit') setIsDraggingCommentEditImage(false);
    if (!file) return;
    event.preventDefault();
    void handleUploadImage(file, target);
  };

  const handleFilePick = (
    event: ChangeEvent<HTMLInputElement>,
    target: 'body' | 'comment' | 'commentEdit',
  ) => {
    const file = event.target.files?.[0] ?? null;
    event.target.value = '';
    void handleUploadImage(file, target);
  };

  const handleResizePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (isNarrow) return;
    event.preventDefault();
    const startX = event.clientX;
    const startWidth = inspectorWidth;
    setIsResizing(true);

    const handlePointerMove = (moveEvent: PointerEvent) => {
      const delta = startX - moveEvent.clientX;
      setInspectorWidth(startWidth + delta);
    };

    const handlePointerUp = () => {
      setIsResizing(false);
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUp);
      window.removeEventListener('pointercancel', handlePointerUp);
      endResize.current = () => {};
    };

    endResize.current = handlePointerUp;
    window.addEventListener('pointercancel', handlePointerUp);
    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', handlePointerUp);
  };

  const resolvedSubIssues = issue.subIssues.map((sub) => ({
    ...sub,
    resolvedState: subIssueOverrides[sub.id] ?? sub.state,
  }));
  const completedSubCount = resolvedSubIssues.filter(
    (s) => s.resolvedState === 'CLOSED',
  ).length;
  const subProgressPct =
    resolvedSubIssues.length > 0
      ? Math.round((completedSubCount / resolvedSubIssues.length) * 100)
      : 0;

  return (
    <>
      {isNarrow && !expanded && (
        <div
          aria-hidden="true"
          onClick={() => void selectIssue(null)}
          className="fixed inset-0 z-30 bg-black/50"
        />
      )}

      <aside
        aria-label={`Issue #${issue.number} inspector`}
        style={!expanded && !isNarrow ? { width: inspectorWidth } : undefined}
        className={[
          'issue-inspector flex h-full shrink-0 flex-col border-l border-[var(--border-subtle)] bg-[var(--bg-sidebar)]',
          expanded
            ? 'inspector-expanded absolute inset-0 z-30'
            : isNarrow
              ? 'fixed inset-y-0 right-0 z-40 w-full max-w-[720px] shadow-2xl'
              : 'relative',
        ].join(' ')}
      >
        {/* Left-edge Resize Handle (wide desktop dock) */}
        {!isNarrow && !expanded && (
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label="Resize issue inspector"
            title="Drag to resize inspector (double-click to reset)"
            tabIndex={0}
            aria-valuenow={inspectorWidth}
            onKeyDown={e => {
              if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
                e.preventDefault();
                setInspectorWidth(inspectorWidth + (e.key === 'ArrowLeft' ? 20 : -20));
              }
            }}
            onPointerDown={handleResizePointerDown}
            onDoubleClick={() => setInspectorWidth(520)}
            className={[
              'absolute inset-y-0 -left-0.5 z-20 w-1.5 cursor-col-resize ui-transition-colors',
              isResizing
                ? 'bg-[var(--accent)]'
                : 'bg-transparent hover:bg-[var(--accent-border)]',
            ].join(' ')}
          />
        )}
      {/* Inspector Header */}
      <header className="flex min-h-[52px] shrink-0 items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-5 py-2">
        <div className="flex min-w-0 flex-1 items-center gap-2 text-[13px]">
          <CircleDot
            className={[
              'h-4 w-4 shrink-0',
              issue.state === 'OPEN'
                ? 'text-[var(--status-open)]'
                : 'text-[var(--status-merged)]',
            ].join(' ')}
          />
          <a
            href={issue.htmlUrl}
            target="_blank"
            rel="noreferrer"
            className="flex min-w-0 items-center gap-1.5 text-[var(--text-secondary)] hover:text-[var(--text-primary)] ui-transition-colors"
            title={`Open ${issue.repoFullName} #${issue.number} on GitHub`}
          >
            <span className="truncate">{issue.repoFullName}</span>
            <span className="font-mono shrink-0 text-[var(--text-muted)]">
              #{issue.number}
            </span>
            <ExternalLink className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
          </a>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={() => useWorkflow.getState().openBrief([issue.id])}
            aria-label="Copy issue context for AI"
            title="Copy Markdown brief for AI coding assistant"
            className="inline-flex h-7 items-center gap-1.5 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[12px] font-medium text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)] ui-transition-colors"
          >
            <Sparkles className="h-3.5 w-3.5 text-[var(--accent-hover)]" />
            <span className="hidden sm:inline">Copy for AI</span>
          </button>

          <button
            type="button"
            onClick={() => useWorkflow.getState().openTransfer(issue.id)}
            aria-label="Transfer issue to another repository"
            title="Transfer issue to another repository"
            className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-[13px] text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)] ui-transition-colors"
          >
            <ArrowRightLeft className="h-3.5 w-3.5" />
          </button>

          <button
            type="button"
            onClick={async () => {
              if (!issue.htmlUrl) return;
              try {
                await navigator.clipboard.writeText(`${issue.htmlUrl.trimEnd()} `);
                setCopiedLink(true);
                if (copyTimerRef.current !== null) {
                  window.clearTimeout(copyTimerRef.current);
                }
                copyTimerRef.current = window.setTimeout(() => {
                  setCopiedLink(false);
                  copyTimerRef.current = null;
                }, 1600);
                pushToast({
                  kind: 'success',
                  title: `Copied #${issue.number} link`,
                  durationMs: 2000,
                });
              } catch {
                pushToast({
                  kind: 'error',
                  title: 'Copy failed',
                  message: 'Clipboard access was denied.',
                });
              }
            }}
            aria-label={`Copy GitHub link for #${issue.number}`}
            title={copiedLink ? 'Copied!' : 'Copy GitHub link'}
            className={[
              'inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-[13px] ui-transition-colors',
              copiedLink
                ? 'bg-[var(--bg-surface-active)] text-[var(--status-open)]'
                : 'text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]',
            ].join(' ')}
          >
            {copiedLink ? <Check className="h-3.5 w-3.5" /> : <Link2 className="h-3.5 w-3.5" />}

          </button>

          <button
            type="button"
            onClick={() =>
              issue.isPinned ? void unpinIssue(issue.id) : void pinIssue(issue.id)
            }
            aria-label={issue.isPinned ? 'Unpin issue' : 'Pin issue'}
            title={issue.isPinned ? 'Unpin from top bar' : 'Pin to top bar'}
            className={[
              'inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-[13px] ui-transition-colors',
              issue.isPinned
                ? 'bg-[var(--accent-subtle)] text-[var(--accent-hover)] hover:bg-[var(--bg-surface-active)]'
                : 'text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]',
            ].join(' ')}
          >
            {issue.isPinned ? (
              <PinOff className="h-3.5 w-3.5" />
            ) : (
              <Pin className="h-3.5 w-3.5" />
            )}

          </button>

          {issue.state === 'OPEN' && (
            <button
              type="button"
              onClick={() =>
                issue.isHidden ? void unhideIssue(issue.id) : void hideIssue(issue.id)
              }
              aria-label={issue.isHidden ? 'Unhide issue' : 'Hide issue locally'}
              title={
                issue.isHidden
                  ? 'Restore issue to board'
                  : 'Hide locally (does not close on GitHub)'
              }
              className={[
                'inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-[13px] ui-transition-colors',
                issue.isHidden
                  ? 'bg-[var(--bg-surface-active)] text-[var(--accent-hover)] hover:bg-[var(--bg-surface-hover)]'
                  : 'text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]',
              ].join(' ')}
            >
              {issue.isHidden ? (
                <Eye className="h-3.5 w-3.5" />
              ) : (
                <EyeOff className="h-3.5 w-3.5" />
              )}

            </button>
          )}

          <button
            type="button"
            onClick={() => setExpanded((value) => !value)}
            aria-label={expanded ? 'Restore issue inspector' : 'Expand issue inspector'}
            title={expanded ? 'Restore inspector' : 'Expand inspector'}
            className="flex h-7 w-7 items-center justify-center rounded-md text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)]"
          >
            {expanded ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}
          </button>
          <button
            type="button"
            onClick={() => void selectIssue(null)}
            aria-label="Close issue inspector"
            className="flex h-7 w-7 items-center justify-center rounded-md text-[var(--text-muted)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)] ui-transition-colors"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </header>

      {/* Scrollable Inspector Body */}
      <div key={issue.id} className="inspector-content min-h-0 flex-1 overflow-y-auto px-5 py-5 sm:px-6">
        {/* Title (Inline Editable) */}
        <section aria-label="Issue title" className="pb-4">
          {isEditingTitle ? (
            <div className="space-y-2">
              <input
                type="text"
                value={draftTitle}
                onChange={(e) => setDraftTitle(e.target.value)}
                onKeyDown={handleTitleKeyDown}
                autoFocus
                aria-label="Edit issue title"
                className="w-full rounded-md border border-[var(--accent)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-[15px] font-semibold text-[var(--text-primary)] focus:outline-none"
              />
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void handleSaveTitle()}
                  className="inline-flex h-7 items-center gap-1 rounded-md bg-[var(--accent)] px-2.5 text-[13px] font-medium text-white hover:bg-[var(--accent-hover)] ui-transition-colors"
                >
                  <Check className="h-3.5 w-3.5" />
                  <span>Save</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setDraftTitle(issue.title);
                    setIsEditingTitle(false);
                  }}
                  className="inline-flex h-7 items-center rounded-md px-2.5 text-[13px] text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)] ui-transition-colors"
                >
                  Cancel
                </button>
              </div>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => {
                setDraftTitle(issue.title);
                setIsEditingTitle(true);
              }}
              className="group flex w-full items-start justify-between gap-2 rounded-md text-left hover:text-[var(--accent-hover)] ui-transition-colors"
              title="Click to edit title"
            >
              <h2 className="text-[20px] font-semibold leading-snug tracking-[-0.01em] text-[var(--text-primary)] group-hover:text-[var(--text-primary)]">
                {issue.title}
              </h2>
              <Pencil className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--text-muted)] opacity-0 group-hover:opacity-100 ui-transition-colors" />
            </button>
          )}

          <p className="mt-1.5 text-[13px] text-[var(--text-muted)]">
            {issue.authorLogin && <UserAvatar login={issue.authorLogin} url={issue.authorAvatarUrl} />} {issue.authorLogin ? `Opened by @${issue.authorLogin}` : 'Opened'}{' '}
            {formatRelativeTime(issue.createdAt)} · Updated{' '}
            {formatRelativeTime(issue.updatedAt)}
          </p>
        </section>

        {/* Properties Grid */}
        <section
          aria-label="Issue properties"
          className="issue-properties grid gap-x-4 gap-y-2 border-t border-[var(--border-subtle)] py-3 text-[13px]"
        >
          <div className="col-span-full grid grid-cols-[80px_minmax(0,1fr)] items-center gap-3">
            <span className="text-[var(--text-muted)]">Repository</span>
            <div className="flex min-w-0 items-center justify-between gap-2">
              <span className="truncate text-[var(--text-secondary)]">{issue.repoFullName}</span>
              <button
                type="button"
                onClick={() => useWorkflow.getState().openTransfer(issue.id)}
                className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[12px] font-medium text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)] ui-transition-colors"
                title="Transfer to another repository"
                aria-label="Transfer to another repository"
              >
                <ArrowRightLeft className="h-3 w-3 shrink-0" />
                <span>Transfer</span>
              </button>
            </div>
          </div>

          {/* Status Column */}
          <div className="grid grid-cols-[80px_minmax(0,1fr)] items-center gap-3">
            <label htmlFor="inspector-status" className="text-[var(--text-muted)]">
              Status
            </label>
            <select
              id="inspector-status"
              value={issue.columnId ?? sortedColumns[0]?.id ?? ''}
              onChange={(e) => void moveIssue(issue.id, e.target.value)}
              className="h-8 w-full rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 text-[13px] font-medium text-[var(--text-primary)] hover:border-[var(--border-strong)] focus:border-[var(--accent)] focus:outline-none ui-transition-colors"
            >
              {sortedColumns.map((col) => (
                <option
                  key={col.id}
                  value={col.id}
                  className="bg-[#13171e] text-[#eef2f7]"
                >
                  {col.name}
                </option>
              ))}
            </select>
          </div>

          {/* Issue State */}
          <div className="flex items-center gap-2">
            <span className="text-[var(--text-muted)]">State</span>
            <div
              role="radiogroup"
              aria-label="Issue state"
              className="inline-flex h-8 w-fit items-center rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] p-0.5"
            >
              {(['OPEN', 'CLOSED'] as const).map((stateValue) => {
                const active = issue.state === stateValue;
                return (
                  <button
                    key={stateValue}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    onClick={() => {
                      if (stateValue === 'CLOSED' && issue.state === 'OPEN') {
                        requestCloseIssue(issue.id);
                        return;
                      }
                      if (stateValue !== issue.state) {
                        void updateIssue(issue.id, { state: stateValue });
                      }
                    }}
                    className={[
                      'h-full rounded px-2.5 text-[13px] ui-transition-colors',
                      active
                        ? 'bg-[var(--bg-surface-active)] font-medium text-[var(--text-primary)]'
                        : 'text-[var(--text-muted)] hover:text-[var(--text-secondary)]',
                    ].join(' ')}
                  >
                    {stateValue === 'OPEN' ? 'Open' : 'Closed'}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Assignees Editor */}
          <div className="col-span-full grid grid-cols-[80px_minmax(0,1fr)] items-start gap-3">
            <label htmlFor="inspector-assignee-input" className="pt-1.5 text-[var(--text-muted)]">
              Assignees
            </label>
            <div className="flex min-w-0 flex-wrap items-center gap-1.5">
              {issue.assignees.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5">
                  {issue.assignees.map((assignee) => (
                    <span
                      key={assignee.login}
                      className="inline-flex items-center gap-1 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-0.5 text-[13px] text-[var(--text-primary)]"
                    >
                      <UserAvatar login={assignee.login} url={assignee.avatarUrl} /><span>@{assignee.login}</span>
                      <button
                        type="button"
                        onClick={() => void handleRemoveAssignee(assignee.login)}
                        aria-label={`Remove assignee ${assignee.login}`}
                        className="text-[var(--text-muted)] hover:text-[var(--text-primary)] ui-transition-colors"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </span>
                  ))}
                </div>
              )}

              {!showAssigneeInput ? <button type="button" onClick={() => setShowAssigneeInput(true)} className="inline-flex items-center gap-1 py-1 text-[12px] text-[var(--text-muted)] hover:text-[var(--text-primary)]"><Plus className="h-3 w-3" />Add assignee</button> : <div className="flex items-center gap-1.5" onKeyDown={e => {
                if (e.key === 'Escape') { e.stopPropagation(); setShowAssigneeInput(false); }
              }}>
                <button type="button" aria-label="Cancel adding assignee" onClick={() => setShowAssigneeInput(false)}>&times;</button>
                <input
                  autoFocus
                  id="inspector-assignee-input"
                  list="workspace-assignees"
                  type="text"
                  value={newAssigneeLogin}
                  onChange={(e) => setNewAssigneeLogin(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      void handleAddAssignee(newAssigneeLogin);
                    }
                  }}
                  placeholder="Add @username..."
                  className="h-7 min-w-0 flex-1 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none ui-transition-colors"
                />
                <datalist id="workspace-assignees">
                  {knownUsers.map((login) => (
                    <option key={login} value={login} />
                  ))}
                </datalist>
                <button
                  type="button"
                  onClick={() => void handleAddAssignee(newAssigneeLogin)}
                  aria-label="Add assignee"
                  className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] ui-transition-colors"
                >
                  <Plus className="h-3.5 w-3.5" />
                </button>
              </div>}
            </div>
          </div>

          {/* Labels Editor */}
          <div className="col-span-full grid grid-cols-[80px_minmax(0,1fr)] items-start gap-3">
            <label htmlFor="inspector-label-input" className="pt-1.5 text-[var(--text-muted)]">
              Labels
            </label>
            <div className="flex min-w-0 flex-wrap items-center gap-1.5">
              {visibleLabels.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5">
                  {visibleLabels.map((label) => (
                    <span
                      key={label.name}
                      className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-0.5 text-[13px] text-[var(--text-primary)]"
                    >
                      <span
                        className="h-2 w-2 shrink-0 rounded-full"
                        style={{ backgroundColor: normalizeHex(label.color) }}
                        aria-hidden="true"
                      />
                      <span>{label.name}</span>
                      <button
                        type="button"
                        onClick={() => void handleRemoveLabel(label.name)}
                        aria-label={`Remove label ${label.name}`}
                        className="text-[var(--text-muted)] hover:text-[var(--text-primary)] ui-transition-colors"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </span>
                  ))}
                </div>
              )}

              {!showLabelInput ? <button type="button" onClick={() => setShowLabelInput(true)} className="inline-flex items-center gap-1 py-1 text-[12px] text-[var(--text-muted)] hover:text-[var(--text-primary)]"><Plus className="h-3 w-3" />Add label</button> : <div className="flex items-center gap-1.5" onKeyDown={e => {
                if (e.key === 'Escape') { e.stopPropagation(); setShowLabelInput(false); }
              }}>
                <button type="button" aria-label="Cancel adding label" onClick={() => setShowLabelInput(false)}>&times;</button>
                <input
                  autoFocus
                  id="inspector-label-input"
                  list="workspace-labels"
                  type="text"
                  value={newLabelName}
                  onChange={(e) => setNewLabelName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      void handleAddLabel(newLabelName);
                    }
                  }}
                  placeholder="Add label..."
                  className="h-7 min-w-0 flex-1 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none ui-transition-colors"
                />
                <datalist id="workspace-labels">
                  {knownLabels.map((name) => (
                    <option key={name} value={name} />
                  ))}
                </datalist>
                <button
                  type="button"
                  onClick={() => void handleAddLabel(newLabelName)}
                  aria-label="Add label"
                  className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] ui-transition-colors"
                >
                  <Plus className="h-3.5 w-3.5" />
                </button>
              </div>}
            </div>
          </div>
        </section>

        {/* Description (Markdown Viewer / Editor) */}
        <section
          aria-label="Issue description"
          className="border-t border-[var(--border-subtle)] py-4"
        >
          <div className="mb-2.5 flex items-center justify-between gap-2">
            <h3 className="text-[14px] font-semibold text-[var(--text-primary)]">
              Description
            </h3>

            <div
              role="radiogroup"
              aria-label="Description mode"
              className="inline-flex h-7 items-center rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] p-0.5"
            >
              <button
                type="button"
                role="radio"
                aria-checked={bodyMode === 'preview'}
                disabled={isUploadingBodyImage}
                onClick={() => setBodyMode('preview')}
                className={[
                  'h-full rounded px-2 text-[13px] ui-transition-colors',
                  bodyMode === 'preview'
                    ? 'bg-[var(--bg-surface-active)] font-medium text-[var(--text-primary)]'
                    : 'text-[var(--text-muted)] hover:text-[var(--text-secondary)]',
                ].join(' ')}
              >
                Preview
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={bodyMode === 'edit'}
                onClick={() => {
                  if (bodyMode === 'edit') return setBodyMode('preview');
                  setDraftBody(issue.body);
                  setBodyMode('edit');
                }}
                className={[
                  'h-full rounded px-2 text-[13px] ui-transition-colors',
                  bodyMode === 'edit'
                    ? 'bg-[var(--bg-surface-active)] font-medium text-[var(--text-primary)]'
                    : 'text-[var(--text-muted)] hover:text-[var(--text-secondary)]',
                ].join(' ')}
              >
                Edit
              </button>
            </div>
          </div>

          {bodyMode === 'preview' ? (
            issue.body.trim() ? (
              <MarkdownContent content={issue.body} />
            ) : (
              <p className="text-[13px] text-[var(--text-muted)]">
                No description.
              </p>
            )
          ) : (
            <div className="space-y-2">
              <input
                ref={bodyFileInputRef}
                type="file"
                accept="image/png,image/jpeg,image/webp,image/gif"
                onChange={(e) => handleFilePick(e, 'body')}
                className="hidden"
                aria-label="Attach image to description"
              />
              <MarkdownTextarea
                ref={bodyTextareaRef}
                repoFullName={issue.repoFullName}
                value={draftBody}
                onValueChange={setDraftBody}
                onPaste={(e) => handleTextareaPaste(e, 'body')}
                onDragOver={(e) => {
                  e.preventDefault();
                  setIsDraggingBodyImage(true);
                }}
                onDragLeave={() => setIsDraggingBodyImage(false)}
                onDrop={(e) => handleTextareaDrop(e, 'body')}
                rows={8}
                placeholder="Write Markdown description, or paste / drop an image..."
                aria-label="Issue Markdown body"
                className={[
                  'w-full resize-y rounded-md border bg-[var(--bg-surface)] p-2.5 font-mono text-[13px] leading-relaxed text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none ui-transition-colors',
                  isDraggingBodyImage
                    ? 'border-[var(--accent)] bg-[var(--accent-subtle)]'
                    : 'border-[var(--border-default)]',
                ].join(' ')}
              />
              <div className="flex flex-wrap items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => bodyFileInputRef.current?.click()}
                  disabled={isUploadingBodyImage}
                  className="inline-flex h-8 items-center gap-1.5 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 text-[13px] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] disabled:opacity-50 ui-transition-colors"
                >
                  {isUploadingBodyImage ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--accent-hover)]" />
                  ) : (
                    <ImagePlus className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                  )}
                  <span>{isUploadingBodyImage ? 'Uploading...' : 'Attach image'}</span>
                </button>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setDraftBody(issue.body);
                      setBodyMode('preview');
                    }}
                    className="inline-flex h-8 items-center rounded-md px-3 text-[13px] text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)] ui-transition-colors"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleSaveBody()}
                    disabled={isSavingBody || isUploadingBodyImage}
                    className="inline-flex h-8 items-center gap-1.5 rounded-md bg-[var(--accent)] px-3 text-[13px] font-medium text-white hover:bg-[var(--accent-hover)] disabled:opacity-60 ui-transition-colors"
                  >
                    {isSavingBody && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                    <span>Save changes</span>
                  </button>
                </div>
              </div>
            </div>
          )}
        </section>

        {/* Sub-issues Checklist */}
        {resolvedSubIssues.length > 0 && (
          <section
            aria-label="Sub-issues"
            className="border-t border-[var(--border-subtle)] py-4"
          >
            <div className="mb-2 flex items-center justify-between gap-2">
              <h3 className="text-[14px] font-semibold text-[var(--text-primary)]">
                Sub-issues
              </h3>
              <span className="tabular-nums text-[13px] text-[var(--text-muted)]">
                {completedSubCount} of {resolvedSubIssues.length} completed
              </span>
            </div>

            <div className="mb-3 h-1.5 w-full overflow-hidden rounded-full bg-[var(--bg-surface-active)]">
              <div
                className="subtask-progress h-full rounded-full bg-[var(--status-open)] ui-transition-colors"
                style={{ width: `${subProgressPct}%` }}
              />
            </div>

            <ul className="divide-y divide-[var(--border-subtle)]">
              {resolvedSubIssues.map((sub) => {
                const isClosed = sub.resolvedState === 'CLOSED';
                return (
                  <li key={sub.id} className="flex items-start justify-between gap-2 py-2">
                    <button
                      type="button"
                      disabled={!snapshot.issues.some(item => item.id === sub.id)}
                      onClick={() => handleToggleSubIssue(sub.id, sub.resolvedState)}
                      className="flex min-w-0 flex-1 items-start gap-2 text-left text-[13px]"
                    >
                      {isClosed ? (
                        <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-[var(--status-open)]" />
                      ) : (
                        <Circle className="mt-0.5 h-4 w-4 shrink-0 text-[var(--text-muted)]" />
                      )}
                      <span className="font-mono shrink-0 text-[var(--text-muted)]">
                        #{sub.number}
                      </span>
                      <span
                        className={
                          isClosed
                            ? 'text-[var(--text-muted)] line-through'
                            : 'text-[var(--text-primary)]'
                        }
                      >
                        {sub.title}
                      </span>
                    </button>

                    {sub.htmlUrl && (
                      <a
                        href={sub.htmlUrl}
                        target="_blank"
                        rel="noreferrer"
                        aria-label={`Open sub-issue #${sub.number} on GitHub`}
                        className="mt-0.5 shrink-0 text-[var(--text-muted)] hover:text-[var(--text-primary)] ui-transition-colors"
                      >
                        <ExternalLink className="h-3.5 w-3.5" />
                      </a>
                    )}
                  </li>
                );
              })}
            </ul>
          </section>
        )}

        {/* Linked Pull Requests */}
        {issue.linkedPrs.length > 0 && (
          <section
            aria-label="Linked pull requests"
            className="border-t border-[var(--border-subtle)] py-4"
          >
            <h3 className="mb-2 text-[14px] font-semibold text-[var(--text-primary)]">
              Linked pull requests
            </h3>
            <ul className="space-y-2">
              {issue.linkedPrs.map((pr) => {
                const visual = getPrVisual(pr.state);
                const PrIcon = visual.icon;
                return (
                  <li key={[pr.htmlUrl, pr.headSha, pr.state].join()}
                    className="flex items-center gap-3 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2.5 text-[13px] hover:border-[var(--border-default)] ui-transition-colors">
                    <div className="min-w-0 flex-1">
                      <a href={pr.htmlUrl} target="_blank" rel="noreferrer"
                        className="group/pr flex items-start gap-2 font-medium leading-snug text-[var(--text-primary)] hover:text-[var(--accent-hover)] ui-transition-colors">
                        <PrIcon className={`mt-0.5 h-4 w-4 shrink-0 ${visual.colorClass}`} />
                        <span className="min-w-0 [overflow-wrap:anywhere]">
                          <span className="mr-1.5 font-mono text-[var(--text-muted)]">#{pr.number}</span>
                          {pr.title}
                          <ExternalLink aria-hidden="true" size={12} className="ml-1 inline opacity-0 group-hover/pr:opacity-100 group-focus-visible/pr:opacity-100" />
                        </span>
                      </a>
                      <PrReadinessBadge pr={pr} />
                    </div>
                    <PullRequestActions issueId={issue.id} pr={pr} label={visual.label} color={visual.colorClass} />
                  </li>
                );
              })}
            </ul>
          </section>
        )}

        {/* Private Follow-up & Explicit GitHub Dependencies */}
        <PrivateIssueFields key={issue.id} issue={issue} />

        {/* Comments (Public on GitHub) */}
        <section
          aria-label="Issue comments"
          className="border-t border-[var(--border-subtle)] pt-4"
        >
          <div className="mb-3 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <h3 className="text-[14px] font-semibold text-[var(--text-primary)]">
                Comments
              </h3>
              <span className="inline-flex items-center gap-1 rounded-full border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-0.5 text-[11px] text-[var(--text-muted)]">
                <Globe className="h-3 w-3 shrink-0" />
                <span>Public on GitHub</span>
              </span>
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => void handleRefreshComments()}
                disabled={isRefreshingComments}
                aria-label="Refresh comments"
                title="Refresh comments"
                className="flex h-6 w-6 items-center justify-center rounded text-[var(--text-muted)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)] disabled:opacity-50 ui-transition-colors"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${isRefreshingComments ? 'animate-spin' : ''}`}
                />
              </button>
              <span className="tabular-nums text-[13px] text-[var(--text-muted)]">
                {comments.length}
              </span>
            </div>
          </div>

          {isLoadingDetail && comments.length === 0 ? (
            <div className="flex items-center gap-2 py-3 text-[13px] text-[var(--text-muted)]">
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              <span>Loading comments...</span>
            </div>
          ) : comments.length === 0 ? (
            <p className="pb-3 text-[13px] text-[var(--text-muted)]">
              No comments yet.
            </p>
          ) : (
            <div className="divide-y divide-[var(--border-subtle)]">
              {comments.map((comment) => {
                const isOwnComment = Boolean(
                  snapshot.currentUser &&
                    comment.authorLogin.toLowerCase() ===
                      snapshot.currentUser.toLowerCase(),
                );
                const isEditing = editingCommentId === comment.id;
                const isEdited = Boolean(
                  comment.updatedAt &&
                    comment.createdAt &&
                    comment.updatedAt !== comment.createdAt,
                );
                return (
                  <article key={comment.id} className="group/comment py-3 first:pt-0">
                    <div className="mb-1.5 flex items-center justify-between gap-2 text-[13px]">
                      <span className="min-w-0 truncate font-medium text-[var(--text-primary)]">
                        <UserAvatar login={comment.authorLogin} url={comment.authorAvatarUrl} size={20} /> @{comment.authorLogin}
                      </span>
                      <div className="flex shrink-0 items-center gap-1.5 text-[var(--text-muted)]">
                        {isOwnComment && !isEditing && (
                          <button
                            type="button"
                            onClick={() => handleStartEditComment(comment.id, comment.body)}
                            aria-label="Edit comment"
                            title="Edit comment"
                            className="flex h-6 w-6 items-center justify-center rounded text-[var(--text-muted)] opacity-65 hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)] hover:opacity-100 focus:opacity-100 group-hover/comment:opacity-100 ui-transition-colors"
                          >
                            <Pencil className="h-3.5 w-3.5" />
                          </button>
                        )}
                        <span className="tabular-nums">
                          {formatRelativeTime(comment.createdAt)}
                          {isEdited ? ' · edited' : ''}
                        </span>
                      </div>
                    </div>
                    {isEditing ? (
                      <div className="space-y-2">
                        <input
                          ref={commentEditFileInputRef}
                          type="file"
                          accept="image/png,image/jpeg,image/webp,image/gif"
                          onChange={(e) => handleFilePick(e, 'commentEdit')}
                          className="hidden"
                          aria-label="Attach image to edited comment"
                        />
                        <MarkdownTextarea
                          ref={commentEditTextareaRef}
                          repoFullName={issue.repoFullName}
                          value={editingCommentBody}
                          onValueChange={setEditingCommentBody}
                          onPaste={(e) => handleTextareaPaste(e, 'commentEdit')}
                          onDragOver={(e) => {
                            e.preventDefault();
                            setIsDraggingCommentEditImage(true);
                          }}
                          onDragLeave={() => setIsDraggingCommentEditImage(false)}
                          onDrop={(e) => handleTextareaDrop(e, 'commentEdit')}
                          onKeyDown={(e) => {
                            if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                              e.preventDefault();
                              void handleSaveCommentEdit();
                            } else if (e.key === 'Escape') {
                              e.preventDefault();
                              e.stopPropagation();
                              handleCancelEditComment();
                            }
                          }}
                          autoFocus
                          rows={4}
                          aria-label="Edit comment body"
                          className={[
                            'w-full resize-y rounded-md border bg-[var(--bg-surface)] p-2.5 text-[14px] leading-relaxed text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none ui-transition-colors',
                            isDraggingCommentEditImage
                              ? 'border-[var(--accent)] bg-[var(--accent-subtle)]'
                              : 'border-[var(--border-default)]',
                          ].join(' ')}
                        />
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <button
                            type="button"
                            onClick={() => commentEditFileInputRef.current?.click()}
                            disabled={isUploadingCommentEditImage}
                            className="inline-flex h-7 items-center gap-1.5 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[13px] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] disabled:opacity-50 ui-transition-colors"
                          >
                            {isUploadingCommentEditImage ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--accent-hover)]" />
                            ) : (
                              <ImagePlus className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                            )}
                            <span>{isUploadingCommentEditImage ? 'Uploading...' : 'Attach image'}</span>
                          </button>

                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={handleCancelEditComment}
                              className="inline-flex h-7 items-center rounded-md px-2.5 text-[13px] text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)] ui-transition-colors"
                            >
                              Cancel
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleSaveCommentEdit()}
                              disabled={
                                !editingCommentBody.trim() ||
                                isSavingCommentEdit ||
                                isUploadingCommentEditImage
                              }
                              className="inline-flex h-7 items-center gap-1.5 rounded-md bg-[var(--accent)] px-3 text-[13px] font-medium text-white hover:bg-[var(--accent-hover)] disabled:opacity-50 ui-transition-colors"
                            >
                              {isSavingCommentEdit && (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              )}
                              <span>Save</span>
                            </button>
                          </div>
                        </div>
                      </div>
                    ) : (
                      <MarkdownContent content={comment.body} />
                    )}
                  </article>
                );
              })}
            </div>
          )}
        </section>
      </div>

      {/* Comment Composer Footer */}
      <form
        onSubmit={(e) => void handleSubmitComment(e)}
        className="shrink-0 border-t border-[var(--border-subtle)] bg-[var(--bg-sidebar)] px-5 py-3"
      >
        <input
          ref={commentFileInputRef}
          type="file"
          accept="image/png,image/jpeg,image/webp,image/gif"
          onChange={(e) => handleFilePick(e, 'comment')}
          className="hidden"
          aria-label="Attach image to comment"
        />
        <MarkdownTextarea
          ref={commentTextareaRef}
          repoFullName={issue.repoFullName}
          value={commentBody}
          onValueChange={setCommentBody}
          onPaste={(e) => handleTextareaPaste(e, 'comment')}
          onDragOver={(e) => {
            e.preventDefault();
            setIsDraggingCommentImage(true);
          }}
          onDragLeave={() => setIsDraggingCommentImage(false)}
          onDrop={(e) => handleTextareaDrop(e, 'comment')}
          onKeyDown={(e) => {
            if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
              e.preventDefault();
              void handleSubmitComment();
            }
          }}
          rows={2}
          placeholder="Write a public GitHub comment..."
          aria-label="New public GitHub comment"
          className={[
            'block max-h-[25vh] min-h-[62px] w-full resize-none rounded-md border bg-[var(--bg-surface)] px-2.5 py-2 text-[15px] leading-[1.5] [field-sizing:content] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none ui-transition-colors',
            isDraggingCommentImage
              ? 'border-[var(--accent)] bg-[var(--accent-subtle)]'
              : 'border-[var(--border-default)]',
          ].join(' ')}
        />
        <div className="mt-2 flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => commentFileInputRef.current?.click()}
            disabled={isUploadingCommentImage}
            className="inline-flex h-7 items-center gap-1.5 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[13px] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] disabled:opacity-50 ui-transition-colors"
            title="Attach an image (PNG, JPG, WebP, or GIF)"
          >
            {isUploadingCommentImage ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--accent-hover)]" />
            ) : (
              <ImagePlus className="h-3.5 w-3.5 text-[var(--text-muted)]" />
            )}
            <span>{isUploadingCommentImage ? 'Uploading...' : 'Attach image'}</span>
          </button>

          <button
            type="submit"
            disabled={!commentBody.trim() || isSubmittingComment || isUploadingCommentImage}
            className="inline-flex h-8 items-center gap-1.5 rounded-md bg-[var(--accent)] px-3 text-[13px] font-medium text-white hover:bg-[var(--accent-hover)] disabled:opacity-50 ui-transition-colors"
          >
            {isSubmittingComment ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Send className="h-3.5 w-3.5" />
            )}
            <span>Comment</span>
          </button>
        </div>
      </form>
      </aside>
    </>
  );
}
