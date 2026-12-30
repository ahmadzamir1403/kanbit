import { UserAvatar } from './UserAvatar';
import { useEffect, useMemo, useRef, useState, type ChangeEvent, type DragEvent, type FormEvent } from 'react';
import {
  Check,
  Copy,
  ExternalLink,
  Image as ImageIcon,
  KeyRound,
  Loader2,
  LogOut,
  RefreshCw,
  Search,
  ShieldCheck,
  Terminal,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type { BackgroundPreset, ThemeId } from '../lib/appearance';
import {
  getAppInstallInfo,
  isTauriRuntime,
  launchInstalledApp,
  openExternalUrl,
} from '../lib/tauri';
import type { AppInstallInfo, Repository, SyncConfig, SyncMode } from '../lib/types';
import { useBoardStore } from '../store/boardStore';

const THEME_OPTIONS: Array<{
  id: ThemeId;
  label: string;
  swatch: string;
  ground: string;
}> = [
  { id: 'obsidian', label: 'Obsidian', swatch: '#3b82f6', ground: '#0b0d10' },
  { id: 'cyberpunk', label: 'Cyberpunk', swatch: '#06d6f0', ground: '#070812' },
  { id: 'nature', label: 'Nature', swatch: '#34d399', ground: '#09120e' },
];

const BACKGROUND_TILES: Array<{
  id: BackgroundPreset;
  label: string;
  previewUrl?: string;
}> = [
  { id: 'none', label: 'None' },
  { id: 'cyberpunk', label: 'Cyberpunk', previewUrl: '/backgrounds/cyberpunk.webp' },
  { id: 'nature', label: 'Nature', previewUrl: '/backgrounds/nature.webp' },
  { id: 'custom', label: 'Custom' },
];

const SYNC_MODE_OPTIONS: Array<{
  id: SyncMode;
  label: string;
  description: string;
}> = [
  {
    id: 'projects_v2',
    label: 'Projects v2',
    description: 'Syncs board columns directly with a GitHub Project v2 Status single-select field.',
  },
  {
    id: 'labels',
    label: 'Labels',
    description: 'Maps board columns to repository status:* labels via the GitHub Issues API.',
  },
  {
    id: 'hybrid',
    label: 'Hybrid',
    description: 'Updates both the GitHub Project v2 Status field and matching status:* labels.',
  },
];

const POLL_INTERVAL_OPTIONS = [
  { value: 15, label: 'Every 15 seconds' },
  { value: 30, label: 'Every 30 seconds' },
  { value: 45, label: 'Every 45 seconds (Default)' },
  { value: 60, label: 'Every 60 seconds' },
  { value: 120, label: 'Every 2 minutes' },
  { value: 300, label: 'Every 5 minutes' },
];

function formatAuthMethod(method: string): string {
  switch (method) {
    case 'gh_cli':
      return 'GitHub CLI (gh auth token)';
    case 'pat':
      return 'Personal Access Token';
    case 'device_flow':
      return 'GitHub OAuth Device Flow';
    default:
      return 'Not connected';
  }
}

export function SettingsModal() {
  const isOpen = useBoardStore((s) => s.isSettingsModalOpen);
  const snapshot = useBoardStore((s) => s.snapshot);
  const auth = useBoardStore((s) => s.auth);
  const isDemoMode = useBoardStore((s) => s.isDemoMode);
  const deviceCodePrompt = useBoardStore((s) => s.deviceCodePrompt);
  const isRefreshingCatalog = useBoardStore((s) => s.isRefreshingCatalog);
  const appearance = useBoardStore((s) => s.appearance);
  const customBackgroundUrl = useBoardStore((s) => s.customBackgroundUrl);
  const idleMinutes = useBoardStore((s) => s.idleMinutes);
  const minimizeToTopEdge = useBoardStore(s => s.minimizeToTopEdge);
  const dragOutsideToPasteLink = useBoardStore((s) => s.dragOutsideToPasteLink);

  const closeSettingsModal = useBoardStore((s) => s.closeSettingsModal);
  const updateSyncConfig = useBoardStore((s) => s.updateSyncConfig);
  const refreshRemoteCatalog = useBoardStore((s) => s.refreshRemoteCatalog);
  const setTheme = useBoardStore((s) => s.setTheme);
  const updateAppearance = useBoardStore((s) => s.updateAppearance);
  const importCustomBackground = useBoardStore((s) => s.importCustomBackground);
  const removeCustomBackground = useBoardStore((s) => s.removeCustomBackground);
  const setDragOutsideToPasteLink = useBoardStore((s) => s.setDragOutsideToPasteLink);
  const importGhCliAuth = useBoardStore((s) => s.importGhCliAuth);
  const setPatAuth = useBoardStore((s) => s.setPatAuth);
  const startDeviceFlowAuth = useBoardStore((s) => s.startDeviceFlowAuth);
  const logoutAuth = useBoardStore((s) => s.logoutAuth);

  const [draftConfig, setDraftConfig] = useState<SyncConfig>(snapshot.syncConfig);
  const [repoSearch, setRepoSearch] = useState('');
  const [patInput, setPatInput] = useState('');
  const [authBusy, setAuthBusy] = useState<'gh_cli' | 'pat' | 'device' | 'logout' | null>(null);
  const [confirmLogout, setConfirmLogout] = useState(false);
  const [savingConfig, setSavingConfig] = useState(false);
  const [copiedCode, setCopiedCode] = useState(false);
  const [isImportingBg, setIsImportingBg] = useState(false);
  const [isDraggingImage, setIsDraggingImage] = useState(false);
  const [installInfo, setInstallInfo] = useState<AppInstallInfo | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const wasOpenRef = useRef(false);

  useEffect(() => {
    if (!isOpen) return;
    let active = true;
    void getAppInstallInfo()
      .then((info) => {
        if (active) setInstallInfo(info);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [isOpen]);

  // Initialize draft settings only on closed -> open transition so background syncs
  // or remote catalog refreshes do not wipe unsaved edits, repo search, or PAT input.
  useEffect(() => {
    if (!isOpen) {
      wasOpenRef.current = false;
      return;
    }
    if (wasOpenRef.current) return;
    wasOpenRef.current = true;

    setDraftConfig({
      ...snapshot.syncConfig,
      trackedRepoIds: [...snapshot.syncConfig.trackedRepoIds],
    });
    setRepoSearch('');
    setPatInput('');
    setCopiedCode(false);
  }, [isOpen, snapshot.syncConfig]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        closeSettingsModal();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, closeSettingsModal]);

  const effectiveTrackedSet = useMemo(() => {
    if (draftConfig.trackingMode === 'explicit' || draftConfig.trackedRepoIds.length > 0) {
      return new Set(draftConfig.trackedRepoIds);
    }
    return new Set(
      snapshot.repositories.filter((r) => !r.isHidden).map((r) => r.id),
    );
  }, [draftConfig.trackingMode, draftConfig.trackedRepoIds, snapshot.repositories]);

  const groupedRepos = useMemo(() => {
    const query = repoSearch.trim().toLowerCase();
    const filtered = query
      ? snapshot.repositories.filter(
          (repo) =>
            repo.fullName.toLowerCase().includes(query) ||
            repo.owner.toLowerCase().includes(query) ||
            repo.name.toLowerCase().includes(query),
        )
      : snapshot.repositories;

    const byOwner = new Map<string, Repository[]>();
    for (const repo of filtered) {
      const list = byOwner.get(repo.owner) ?? [];
      list.push(repo);
      byOwner.set(repo.owner, list);
    }

    return Array.from(byOwner.entries())
      .sort((a, b) => a[0].toLowerCase().localeCompare(b[0].toLowerCase()))
      .map(([owner, repos]) => [
        owner,
        [...repos].sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase())),
      ] as const);
  }, [snapshot.repositories, repoSearch]);

  if (!isOpen) return null;

  const activeModeInfo =
    SYNC_MODE_OPTIONS.find((opt) => opt.id === draftConfig.mode) ?? SYNC_MODE_OPTIONS[2];

  const handleImportGhCli = async () => {
    setAuthBusy('gh_cli');
    await importGhCliAuth();
    setAuthBusy(null);
  };

  const handleSavePat = async (event: FormEvent) => {
    event.preventDefault();
    const trimmed = patInput.trim();
    if (!trimmed) return;
    setAuthBusy('pat');
    const result = await setPatAuth(trimmed);
    setAuthBusy(null);
    if (result?.authenticated) {
      setPatInput('');
    }
  };

  const handleStartDeviceFlow = async () => {
    setAuthBusy('device');
    await startDeviceFlowAuth();
    setAuthBusy(null);
  };

  const handleLogout = async () => {
    setAuthBusy('logout');
    await logoutAuth();
    setAuthBusy(null);
  };

  const handleCopyDeviceCode = async () => {
    if (!deviceCodePrompt) return;
    try {
      await navigator.clipboard.writeText(deviceCodePrompt.userCode);
      setCopiedCode(true);
      window.setTimeout(() => setCopiedCode(false), 2000);
    } catch {
      // Clipboard API unavailable in restricted context
    }
  };

  const selectTracked = (ids: string[]) => {
    setDraftConfig(prev => ({ ...prev, trackingMode: 'explicit', trackedRepoIds: ids }));
  };

  const toggleOrgRepos = (repos: Repository[], selectAll: boolean) => {
    const next = new Set(effectiveTrackedSet);
    for (const repo of repos) {
      if (selectAll) next.add(repo.id);
      else next.delete(repo.id);
    }
    selectTracked([...next]);
  };

  const handleSaveConfig = async () => {
    setSavingConfig(true);
    await updateSyncConfig(draftConfig);
    setSavingConfig(false);
    closeSettingsModal();
  };

  const handleImportImageFile = async (file: File | null) => {
    if (!file || isImportingBg) return;
    setIsImportingBg(true);
    await importCustomBackground(file);
    setIsImportingBg(false);
  };

  const handleFileInputChange = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0] ?? null;
    event.target.value = '';
    void handleImportImageFile(file);
  };

  const handleBackgroundDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setIsDraggingImage(false);
    const file = event.dataTransfer.files?.[0] ?? null;
    void handleImportImageFile(file);
  };

  const handleSelectBackgroundTile = (preset: BackgroundPreset) => {
    if (preset === 'custom' && !customBackgroundUrl) {
      fileInputRef.current?.click();
      return;
    }
    updateAppearance({ backgroundPreset: preset });
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="settings-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-3 sm:p-4"
      onClick={closeSettingsModal}
    >
      <div
        className="workspace-glass flex max-h-[88vh] w-full max-w-[min(640px,calc(100vw-24px))] flex-col overflow-hidden rounded-lg border border-[var(--border-default)] bg-[var(--bg-sidebar)] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="flex shrink-0 items-center justify-between border-b border-[var(--border-subtle)] px-5 py-3.5">
          <h2
            id="settings-modal-title"
            className="text-[15px] font-semibold tracking-[-0.015em] text-[var(--text-primary)]"
          >
            Workspace settings
          </h2>
          <button
            type="button"
            onClick={closeSettingsModal}
            data-dismiss-dialog aria-label="Close settings dialog"
            className="flex h-7 w-7 items-center justify-center rounded-md text-[var(--text-muted)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)] ui-transition-colors"
          >
            <X className="h-4 w-4" />
          </button>
        </header>

        <div className="min-h-0 flex-1 space-y-6 overflow-y-auto px-5 py-4 text-[13px]">
          {/* Section 1: GitHub Authentication */}
          <section aria-label="GitHub authentication" className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-[14px] font-semibold text-[var(--text-primary)]">
                GitHub authentication
              </h3>
              {isDemoMode && (
                <span className="text-[13px] text-[var(--text-muted)]">
                  Browser preview mode
                </span>
              )}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-3.5 py-2.5">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  {auth.username ? <UserAvatar login={auth.username} url={auth.avatarUrl} size={28} />
                    : <ShieldCheck className="h-4 w-4 text-[var(--text-muted)]" />}
                  <span className="font-medium text-[var(--text-primary)]">
                    {auth.authenticated && auth.username
                      ? `Signed in as @${auth.username}`
                      : 'Not connected to GitHub'}
                  </span>
                </div>
                <p className="mt-0.5 text-[13px] text-[var(--text-muted)]">
                  {formatAuthMethod(auth.method)}
                  {auth.scopes.length > 0 ? ` · Scopes: ${auth.scopes.join(', ')}` : ''}
                </p>
              </div>

              <button
                  type="button"
                  onClick={() => confirmLogout ? void handleLogout() : setConfirmLogout(true)}
                  disabled={authBusy !== null}
                  className="inline-flex h-8 items-center gap-1.5 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface-elevated)] px-2.5 text-[13px] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] disabled:opacity-50 ui-transition-colors"
                >
                  {authBusy === 'logout' ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <LogOut className="h-3.5 w-3.5" />
                  )}
                  <span>{auth.authenticated ? (confirmLogout ? 'Confirm sign out' : 'Sign out') : (confirmLogout ? 'Confirm removal' : 'Clear local data')}</span>
                </button>
            </div>

            {confirmLogout && <p role="alert" className="text-sm text-[var(--text-secondary)]">
              This removes private notes, saved filters and unsynced edits from this device.{' '}
              <button className="underline" onClick={() => setConfirmLogout(false)}>Cancel</button>
            </p>}
            {/* Quick Auth Actions */}
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <button
                type="button"
                onClick={() => void handleImportGhCli()}
                disabled={authBusy !== null}
                className="inline-flex h-9 items-center justify-center gap-2 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-3 text-[13px] font-medium text-[var(--text-primary)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-surface-hover)] disabled:opacity-50 ui-transition-colors"
              >
                {authBusy === 'gh_cli' ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Terminal className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                )}
                <span>Import gh auth token</span>
              </button>

              <button
                type="button"
                onClick={() => void handleStartDeviceFlow()}
                disabled={authBusy !== null}
                className="inline-flex h-9 items-center justify-center gap-2 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-3 text-[13px] font-medium text-[var(--text-primary)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-surface-hover)] disabled:opacity-50 ui-transition-colors"
              >
                {authBusy === 'device' ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <KeyRound className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                )}
                <span>GitHub OAuth Device Flow</span>
              </button>
            </div>

            {/* Active Device Flow Code Display */}
            {deviceCodePrompt && (
              <div className="rounded-md border border-[var(--accent-border)] bg-[var(--accent-subtle)] px-3.5 py-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="text-[13px] font-medium text-[var(--text-primary)]">
                      Enter this one-time code on GitHub
                    </p>
                    <p className="mt-1 font-mono text-[16px] font-semibold tracking-[0.08em] text-[var(--text-primary)]">
                      {deviceCodePrompt.userCode}
                    </p>
                    <p className="mt-1 select-all font-mono text-[13px] text-[var(--text-secondary)]">
                      {deviceCodePrompt.verificationUri}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void handleCopyDeviceCode()}
                      className="inline-flex h-8 items-center gap-1.5 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 text-[13px] text-[var(--text-primary)] hover:border-[var(--border-strong)] ui-transition-colors"
                    >
                      {copiedCode ? (
                        <Check className="h-3.5 w-3.5 text-[var(--status-open)]" />
                      ) : (
                        <Copy className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                      )}
                      <span>{copiedCode ? 'Copied' : 'Copy code'}</span>
                    </button>
                    <a
                      href={deviceCodePrompt.verificationUri}
                      target="_blank"
                      rel="noreferrer"
                      onClick={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        void openExternalUrl(deviceCodePrompt.verificationUri);
                      }}
                      className="inline-flex h-8 items-center gap-1.5 rounded-md bg-[var(--accent)] px-3 text-[13px] font-medium text-white hover:bg-[var(--accent-hover)] ui-transition-colors"
                    >
                      <span>Open GitHub</span>
                      <ExternalLink className="h-3.5 w-3.5" />
                    </a>
                  </div>
                </div>
              </div>
            )}

            <details className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] px-3 py-2 text-[13px] text-[var(--text-secondary)]">
              <summary className="cursor-pointer font-medium text-[var(--accent-hover)]">
                How to get a token
              </summary>
              <ol className="mt-2 list-decimal space-y-1.5 pl-5 leading-5 [&_code]:select-all [&_code]:rounded [&_code]:bg-[var(--bg-surface-elevated)] [&_code]:px-1 [&_code]:text-[var(--text-primary)]">
                <li>
                  Install{' '}
                  <button
                    type="button"
                    className="inline-flex items-center gap-1 font-medium text-[var(--accent-hover)] hover:underline"
                    onClick={() => void openExternalUrl('https://cli.github.com/')}
                  >
                    GitHub CLI <ExternalLink aria-hidden="true" className="h-3 w-3" />
                  </button>
                  {' '}if needed.
                </li>
                <li>Open a terminal. If you need to sign in, run <code>gh auth login</code>.</li>
                <li>Run <code>gh auth token</code>, paste the result below and select <strong>Save token</strong>.</li>
              </ol>
              <p className="mt-2 text-[12px] leading-5 text-[var(--text-muted)]">
                To keep the token off screen, use <strong>Import gh auth token</strong> above after signing in.
              </p>
            </details>

            {/* Personal Access Token Form */}
            <form onSubmit={(e) => void handleSavePat(e)} className="space-y-1.5">
              <label htmlFor="settings-pat-input" className="block text-[var(--text-secondary)]">
                GitHub token
              </label>
              <div className="flex items-center gap-2">
                <input
                  id="settings-pat-input"
                  type="password"
                  value={patInput}
                  onChange={(e) => setPatInput(e.target.value)}
                  placeholder="Paste your token"
                  autoComplete="off"
                  className="h-8 min-w-0 flex-1 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 font-mono text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none ui-transition-colors"
                />
                <button
                  type="submit"
                  disabled={!patInput.trim() || authBusy !== null}
                  className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface-elevated)] px-3 text-[13px] font-medium text-[var(--text-primary)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-surface-hover)] disabled:opacity-50 ui-transition-colors"
                >
                  {authBusy === 'pat' && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  <span>Save token</span>
                </button>
              </div>
            </form>
          </section>

          {/* Section 2: Appearance & Background */}
          <section
            aria-label="Appearance and background"
            className="space-y-3.5 border-t border-[var(--border-subtle)] pt-5"
          >
            <h3 className="text-[14px] font-semibold text-[var(--text-primary)]">
              Appearance & background
            </h3>

            {/* Theme Segmented Control */}
            <div className="space-y-1.5">
              <span className="block font-medium text-[var(--text-secondary)]">Theme</span>
              <div
                role="radiogroup"
                aria-label="Color theme"
                className="grid grid-cols-3 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] p-0.5"
              >
                {THEME_OPTIONS.map((option) => {
                  const isSelected = appearance.theme === option.id;
                  return (
                    <button
                      key={option.id}
                      type="button"
                      role="radio"
                      aria-checked={isSelected}
                      onClick={() => setTheme(option.id)}
                      className={[
                        'inline-flex h-8 items-center justify-center gap-2 rounded px-3 text-[13px] ui-transition-colors',
                        isSelected
                          ? 'bg-[var(--bg-surface-active)] font-medium text-[var(--text-primary)]'
                          : 'text-[var(--text-muted)] hover:text-[var(--text-secondary)]',
                      ].join(' ')}
                    >
                      <span
                        className="flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-full border border-white/20"
                        style={{ backgroundColor: option.ground }}
                        aria-hidden="true"
                      >
                        <span
                          className="h-1.5 w-1.5 rounded-full"
                          style={{ backgroundColor: option.swatch }}
                        />
                      </span>
                      <span>{option.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Workspace Background Picker */}
            <div className="space-y-2">
              <span className="block font-medium text-[var(--text-secondary)]">
                Today background
              </span>

              <div
                role="radiogroup"
                aria-label="Today background preset"
                className="grid grid-cols-2 gap-2 sm:grid-cols-4"
              >
                {BACKGROUND_TILES.map((tile) => {
                  const isSelected = appearance.backgroundPreset === tile.id;
                  const bgImageUrl =
                    tile.id === 'custom' ? customBackgroundUrl : (tile.previewUrl ?? null);

                  return (
                    <button
                      key={tile.id}
                      type="button"
                      role="radio"
                      aria-checked={isSelected}
                      onClick={() => handleSelectBackgroundTile(tile.id)}
                      className={[
                        'group overflow-hidden rounded-md border text-left ui-transition-colors',
                        isSelected
                          ? 'border-[var(--accent)] bg-[var(--accent-subtle)]'
                          : 'border-[var(--border-default)] bg-[var(--bg-surface)] hover:border-[var(--border-strong)]',
                      ].join(' ')}
                    >
                      <div
                        className="relative flex h-14 w-full items-center justify-center bg-[var(--bg-canvas)] bg-cover bg-center"
                        style={
                          bgImageUrl
                            ? { backgroundImage: `url("${bgImageUrl}")` }
                            : undefined
                        }
                      >
                        {tile.id === 'none' && (
                          <span className="text-[13px] text-[var(--text-muted)]">Solid</span>
                        )}
                        {tile.id === 'custom' && !customBackgroundUrl && (
                          <Upload className="h-4 w-4 text-[var(--text-muted)] group-hover:text-[var(--text-primary)] ui-transition-colors" />
                        )}
                      </div>
                      <div className="flex items-center justify-between gap-1.5 border-t border-[var(--border-subtle)] px-2.5 py-1.5 text-[13px]">
                        <span
                          className={
                            isSelected
                              ? 'font-medium text-[var(--text-primary)]'
                              : 'text-[var(--text-secondary)]'
                          }
                        >
                          {tile.label}
                        </span>
                        {isSelected && (
                          <Check className="h-3.5 w-3.5 shrink-0 text-[var(--accent-hover)]" />
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>

              {/* Custom Image Dropzone & Import Controls */}
              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  setIsDraggingImage(true);
                }}
                onDragLeave={() => setIsDraggingImage(false)}
                onDrop={handleBackgroundDrop}
                className={[
                  'flex flex-wrap items-center justify-between gap-2.5 rounded-md border border-dashed px-3 py-2.5 ui-transition-colors',
                  isDraggingImage
                    ? 'border-[var(--accent)] bg-[var(--accent-subtle)]'
                    : 'border-[var(--border-default)] bg-[var(--bg-surface)]',
                ].join(' ')}
              >
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp,image/gif"
                  onChange={handleFileInputChange}
                  className="hidden"
                  aria-label="Import custom background image"
                />

                <div className="flex min-w-0 flex-1 items-center gap-2 text-[13px]">
                  <ImageIcon className="h-4 w-4 shrink-0 text-[var(--text-muted)]" />
                  <span className="truncate text-[var(--text-secondary)]">
                    {isDraggingImage
                      ? 'Drop image to set as Today background'
                      : customBackgroundUrl && appearance.customBackgroundName
                        ? appearance.customBackgroundName
                        : 'Drop an image here or import PNG, JPG, WebP, or GIF'}
                  </span>
                </div>

                <div className="flex shrink-0 items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    disabled={isImportingBg}
                    className="inline-flex h-7 items-center gap-1.5 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface-elevated)] px-2.5 text-[13px] font-medium text-[var(--text-primary)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-surface-hover)] disabled:opacity-50 ui-transition-colors"
                  >
                    {isImportingBg ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Upload className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                    )}
                    <span>Import image</span>
                  </button>

                  {customBackgroundUrl && (
                    <button
                      type="button"
                      onClick={() => void removeCustomBackground()}
                      className="inline-flex h-7 items-center gap-1 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface-elevated)] px-2 text-[13px] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] ui-transition-colors"
                      title="Remove custom background image"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      <span>Remove</span>
                    </button>
                  )}
                </div>
              </div>
            </div>

            {/* Backdrop Dim & Blur Sliders (shown when a background image is active) */}
            {appearance.backgroundPreset !== 'none' && (
              <div className="grid grid-cols-1 gap-3 pt-1 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2 text-[13px]">
                    <label
                      htmlFor="settings-bg-dim"
                      className="font-medium text-[var(--text-secondary)]"
                    >
                      Backdrop dim
                    </label>
                    <span className="tabular-nums text-[var(--text-muted)]">
                      {appearance.backgroundDim}%
                    </span>
                  </div>
                  <input
                    id="settings-bg-dim"
                    type="range"
                    min={30}
                    max={90}
                    step={1}
                    value={appearance.backgroundDim}
                    onChange={(e) =>
                      updateAppearance({ backgroundDim: Number(e.target.value) })
                    }
                    className="w-full cursor-pointer accent-[var(--accent)]"
                  />
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2 text-[13px]">
                    <label
                      htmlFor="settings-bg-blur"
                      className="font-medium text-[var(--text-secondary)]"
                    >
                      Backdrop blur
                    </label>
                    <span className="tabular-nums text-[var(--text-muted)]">
                      {appearance.backgroundBlur}px
                    </span>
                  </div>
                  <input
                    id="settings-bg-blur"
                    type="range"
                    min={0}
                    max={20}
                    step={1}
                    value={appearance.backgroundBlur}
                    onChange={(e) =>
                      updateAppearance({ backgroundBlur: Number(e.target.value) })
                    }
                    className="w-full cursor-pointer accent-[var(--accent)]"
                  />
                </div>
              </div>
            )}
          </section>

          {/* Section 3: Workflow & Interactions */}
          <section
            aria-label="Workflow and interactions"
            className="space-y-3 border-t border-[var(--border-subtle)] pt-5"
          >
            <h3 className="text-[14px] font-semibold text-[var(--text-primary)]">
              Workflow & interactions
            </h3>
            <div className="my-3 flex items-center gap-3 text-[13px]">
              <label className="flex-1" htmlFor="idle-time">Idle animation</label>
              <select id="idle-time" className="rounded bg-[var(--bg-surface)] px-2 py-1"
                value={idleMinutes} onChange={(e) => useBoardStore.getState().setIdleMinutes(Number(e.target.value))}>
                {[0, 1, 3, 5, 10, 15].map(m => <option key={m} value={m}>{m ? m + ' min' : 'Off'}</option>)}
              </select>
              <button type="button" className="text-[var(--accent-hover)]"
                onClick={() => useBoardStore.setState({ previewIdle: true })}>Preview</button>
            </div>

            <label className="flex cursor-pointer items-start justify-between gap-4 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-3.5 py-2.5 hover:border-[var(--border-strong)] ui-transition-colors">
              <div className="min-w-0">
                <span className="block font-medium text-[var(--text-primary)]">
                  Drag issue outside window to paste link
                </span>
                <p className="mt-0.5 text-[13px] leading-snug text-[var(--text-muted)]">
                  Hold a card for 0.5 seconds, then drag it outside Kanbit to paste its GitHub link.
                </p>
              </div>
              <input
                type="checkbox"
                checked={dragOutsideToPasteLink}
                onChange={(e) => setDragOutsideToPasteLink(e.target.checked)}
                aria-label="Drag issue outside window to paste link"
                className="mt-1 h-4 w-4 shrink-0 cursor-pointer rounded accent-[var(--accent)]"
              />
            </label>

            {/Windows/i.test(navigator.userAgent) && (
              <label className="flex cursor-pointer items-start justify-between gap-4 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-3.5 py-2.5 hover:border-[var(--border-strong)] ui-transition-colors">
                <span className="font-medium text-[var(--text-primary)]">
                  Minimize to top edge
                  <span className="mt-0.5 block text-[13px] font-normal leading-snug text-[var(--text-muted)]">
                    Move the pointer to the top center of the screen and click Kanbit to restore.
                  </span>
                </span>
                <input type="checkbox" aria-label="Minimize to top edge" checked={minimizeToTopEdge}
                  onChange={e => useBoardStore.getState().setMinimizeToTopEdge(e.target.checked)}
                  className="mt-1 h-4 w-4 shrink-0 cursor-pointer accent-[var(--accent)]" />
              </label>
            )}
          </section>

          {/* Section 4: Sync Mode & Schedule */}
          <section
            aria-label="Sync mode configuration"
            className="space-y-3 border-t border-[var(--border-subtle)] pt-5"
          >
            <h3 className="text-[14px] font-semibold text-[var(--text-primary)]">
              Sync mode
            </h3>

            <div
              role="radiogroup"
              aria-label="GitHub status sync mode"
              className="grid grid-cols-3 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] p-0.5"
            >
              {SYNC_MODE_OPTIONS.map((option) => {
                const isSelected = draftConfig.mode === option.id;
                return (
                  <button
                    key={option.id}
                    type="button"
                    role="radio"
                    aria-checked={isSelected}
                    onClick={() =>
                      setDraftConfig((prev) => ({
                        ...prev,
                        mode: option.id,
                        activeProjectId:
                          option.id === 'labels'
                            ? null
                            : prev.activeProjectId ?? snapshot.projects[0]?.id ?? null,
                      }))
                    }
                    className={[
                      'h-8 rounded px-3 text-[13px] ui-transition-colors',
                      isSelected
                        ? 'bg-[var(--bg-surface-active)] font-medium text-[var(--text-primary)]'
                        : 'text-[var(--text-muted)] hover:text-[var(--text-secondary)]',
                    ].join(' ')}
                  >
                    {option.label}
                  </button>
                );
              })}
            </div>

            <p className="text-[13px] text-[var(--text-muted)]">{activeModeInfo.description}</p>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <label
                  htmlFor="settings-active-project"
                  className="block font-medium text-[var(--text-secondary)]"
                >
                  Active Project v2
                </label>
                <select
                  id="settings-active-project"
                  value={draftConfig.activeProjectId ?? ''}
                  disabled={draftConfig.mode === 'labels'}
                  onChange={(e) =>
                    setDraftConfig((prev) => ({
                      ...prev,
                      activeProjectId: e.target.value || null,
                    }))
                  }
                  className="h-9 w-full rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 text-[13px] text-[var(--text-primary)] hover:border-[var(--border-strong)] focus:border-[var(--accent)] focus:outline-none disabled:opacity-45 ui-transition-colors"
                >
                  <option value="" className="bg-[#13171e] text-[#eef2f7]">
                    No project selected
                  </option>
                  {snapshot.projects.map((proj) => (
                    <option
                      key={proj.id}
                      value={proj.id}
                      className="bg-[#13171e] text-[#eef2f7]"
                    >
                      {proj.owner} / {proj.title} (#{proj.number})
                    </option>
                  ))}
                </select>
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="settings-poll-interval"
                  className="block font-medium text-[var(--text-secondary)]"
                >
                  Background poll interval
                </label>
                <select
                  id="settings-poll-interval"
                  value={draftConfig.pollIntervalSecs}
                  onChange={(e) =>
                    setDraftConfig((prev) => ({
                      ...prev,
                      pollIntervalSecs: Number(e.target.value),
                    }))
                  }
                  className="h-9 w-full rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 text-[13px] text-[var(--text-primary)] hover:border-[var(--border-strong)] focus:border-[var(--accent)] focus:outline-none ui-transition-colors"
                >
                  {POLL_INTERVAL_OPTIONS.map((opt) => (
                    <option
                      key={opt.value}
                      value={opt.value}
                      className="bg-[#13171e] text-[#eef2f7]"
                    >
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          </section>

          {/* Section 3: Tracked Repositories */}
          <section
            aria-label="Tracked repositories"
            className="space-y-2.5 border-t border-[var(--border-subtle)] pt-5"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2.5">
                <h3 className="text-[14px] font-semibold text-[var(--text-primary)]">
                  Tracked repositories
                </h3>
                <span className="tabular-nums text-[13px] text-[var(--text-muted)]">
                  {effectiveTrackedSet.size} of {snapshot.repositories.length} active
                </span>
              </div>

              <button
                type="button"
                onClick={() => void refreshRemoteCatalog()}
                disabled={isRefreshingCatalog || !auth.authenticated}
                className="inline-flex h-7 items-center gap-1.5 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 text-[13px] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] disabled:opacity-50 ui-transition-colors"
                title="Fetch latest organizations, repositories, and Projects v2 from GitHub"
              >
                <RefreshCw
                  className={[
                    'h-3.5 w-3.5 shrink-0',
                    isRefreshingCatalog ? 'animate-spin text-[var(--accent-hover)]' : '',
                  ].join(' ')}
                />
                <span>{isRefreshingCatalog ? 'Refreshing...' : 'Refresh repos & projects'}</span>
              </button>
            </div>

            {snapshot.repositories.length > 0 && (
              <div className="flex items-center gap-4 text-[13px]">
                <button type="button" className="font-medium text-[var(--accent-hover)] hover:underline"
                  onClick={() => selectTracked(snapshot.repositories.map(repo => repo.id))}>
                  Select all
                </button>
                <button type="button" className="font-medium text-[var(--accent-hover)] hover:underline"
                  onClick={() => selectTracked([])}>
                  Clear all
                </button>
                {draftConfig.trackingMode === 'explicit' && !effectiveTrackedSet.size && (
                  <span className="text-[var(--text-muted)]">Issue sync paused</span>
                )}
              </div>
            )}

            {snapshot.repositories.length > 8 && (
              <div className="relative flex items-center">
                <Search className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-[var(--text-muted)]" />
                <input
                  type="text"
                  value={repoSearch}
                  onChange={(e) => setRepoSearch(e.target.value)}
                  placeholder="Filter repositories or organizations..."
                  aria-label="Filter tracked repositories"
                  className="h-8 w-full rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] pl-8 pr-7 text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none ui-transition-colors"
                />
                {repoSearch && (
                  <button
                    type="button"
                    onClick={() => setRepoSearch('')}
                    aria-label="Clear repository filter"
                    className="absolute right-1.5 flex h-5 w-5 items-center justify-center rounded text-[var(--text-muted)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)] ui-transition-colors"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            )}

            <div className="max-h-[260px] overflow-y-auto rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)]">
              {snapshot.repositories.length === 0 ? (
                <div className="px-3.5 py-5 text-center text-[13px] text-[var(--text-muted)]">
                  {auth.authenticated
                    ? 'No repositories loaded yet. Click Refresh repos & projects to discover your GitHub repositories.'
                    : 'Sign in to GitHub above to load your organizations and repositories.'}
                </div>
              ) : groupedRepos.length === 0 ? (
                <div className="px-3.5 py-5 text-center text-[13px] text-[var(--text-muted)]">
                  No repositories match "{repoSearch.trim()}".
                </div>
              ) : (
                <div className="divide-y divide-[var(--border-subtle)]">
                  {groupedRepos.map(([owner, repos]) => {
                    const activeInOrg = repos.filter((r) => effectiveTrackedSet.has(r.id)).length;
                    const allSelected = activeInOrg === repos.length;

                    return (
                      <div key={owner}>
                        <div className="flex items-center justify-between gap-2 bg-[var(--bg-surface-elevated)] px-3 py-1.5 text-[13px]">
                          <span className="truncate font-medium text-[var(--text-secondary)]">
                            {owner}
                          </span>
                          <div className="flex shrink-0 items-center gap-3">
                            <span className="tabular-nums text-[var(--text-muted)]">
                              {activeInOrg}/{repos.length}
                            </span>
                            <button
                              type="button"
                              onClick={() => toggleOrgRepos(repos, !allSelected)}
                              className="text-[13px] font-medium text-[var(--accent-hover)] hover:underline"
                            >
                              {allSelected ? 'Clear' : 'Select all'}
                            </button>
                          </div>
                        </div>

                        <div className="divide-y divide-[var(--border-subtle)] border-t border-[var(--border-subtle)]">
                          {repos.map((repo) => {
                            const isTracked = effectiveTrackedSet.has(repo.id);
                            return (
                              <label
                                key={repo.id}
                                className="flex cursor-pointer items-center justify-between gap-3 px-3 py-2 hover:bg-[var(--bg-surface-hover)] ui-transition-colors"
                              >
                                <span className="flex min-w-0 items-center gap-2.5">
                                  <input
                                    type="checkbox"
                                    checked={isTracked}
                                    onChange={() => toggleOrgRepos([repo], !isTracked)}
                                    className="h-4 w-4 rounded accent-[var(--accent)]"
                                  />
                                  <span className="truncate">
                                    <span className="text-[var(--text-muted)]">{repo.owner} / </span>
                                    <span className="font-medium text-[var(--text-primary)]">
                                      {repo.name}
                                    </span>
                                  </span>
                                </span>
                                <span className="tabular-nums shrink-0 text-[13px] text-[var(--text-muted)]">
                                  {repo.openIssueCount} open
                                </span>
                              </label>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </section>

          {/* Section 5: About & updates */}
          <section
            aria-label="About and updates"
            className="space-y-2.5 border-t border-[var(--border-subtle)] pt-5"
          >
            <h3 className="text-[14px] font-semibold text-[var(--text-primary)]">
              About &amp; updates
            </h3>
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-3.5 py-2.5">
              <div className="flex min-w-0 items-center gap-2">
                <span className="font-medium text-[var(--text-primary)]">
                  Kanbit v{installInfo?.version ?? '0.9.3'}
                </span>
                {installInfo && (
                  <span className="rounded-full border border-[var(--border-default)] bg-[var(--bg-surface-elevated)] px-2 py-0.5 text-[11px] font-medium text-[var(--text-secondary)]">
                    {installInfo.installKind === 'portable'
                      ? 'Portable'
                      : installInfo.installKind === 'msi'
                        ? 'MSI'
                        : installInfo.installKind === 'preview'
                          ? 'Preview'
                          : 'Installed'}
                  </span>
                )}
              </div>
              <div className="flex shrink-0 items-center gap-2">
                {installInfo?.installKind === 'portable' &&
                  installInfo.installedExePath && (
                    <button
                      type="button"
                      onClick={() =>
                        void launchInstalledApp().catch((err) => {
                          useBoardStore.getState().pushToast({
                            kind: 'error',
                            title: 'Launch failed',
                            message:
                              err instanceof Error
                                ? err.message
                                : 'Unable to launch installed Kanbit.',
                          });
                        })
                      }
                      className="inline-flex h-8 items-center rounded-md bg-[var(--accent)] px-3 text-[13px] font-medium text-white hover:bg-[var(--accent-hover)] ui-transition-colors"
                    >
                      Switch to installed app
                    </button>
                  )}
                {isTauriRuntime() && (
                  <button
                    type="button"
                    onClick={() =>
                      window.dispatchEvent(new CustomEvent('kanbit:check-updates'))
                    }
                    className="inline-flex h-8 items-center gap-1.5 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface-elevated)] px-2.5 text-[13px] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] ui-transition-colors"
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                    <span>Check for updates</span>
                  </button>
                )}
              </div>
            </div>
          </section>
        </div>

        <footer className="flex shrink-0 items-center justify-end gap-2 border-t border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-5 py-3">
          <button
            type="button"
            onClick={closeSettingsModal}
            className="inline-flex h-8 items-center rounded-md px-3 text-[13px] text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)] ui-transition-colors"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => void handleSaveConfig()}
            disabled={savingConfig}
            className="inline-flex h-8 items-center gap-1.5 rounded-md bg-[var(--accent)] px-3.5 text-[13px] font-medium text-white hover:bg-[var(--accent-hover)] disabled:opacity-50 ui-transition-colors"
          >
            {savingConfig && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            <span>Save settings</span>
          </button>
        </footer>
      </div>
    </div>
  );
}
