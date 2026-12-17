import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Download,
  Loader2,
  RefreshCw,
  X,
} from 'lucide-react';
import type { Update } from '@tauri-apps/plugin-updater';
import { isTauriRuntime } from '../lib/tauri';

type UpdatePhase =
  | 'idle'
  | 'available'
  | 'downloading'
  | 'installing'
  | 'restart'
  | 'error';

const INITIAL_CHECK_DELAY_MS = 4_000;
const CHECK_INTERVAL_MS = 6 * 60 * 60 * 1_000;

function formatMegabytes(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function UpdateNotice() {
  const [phase, setPhase] = useState<UpdatePhase>('idle');
  const [update, setUpdate] = useState<Update | null>(null);
  const [downloadedBytes, setDownloadedBytes] = useState(0);
  const [totalBytes, setTotalBytes] = useState<number | null>(null);
  const [errorMessage, setErrorMessage] = useState('');

  const updateRef = useRef<Update | null>(null);
  const dismissedVersionRef = useRef<string | null>(null);
  const checkingRef = useRef(false);

  useEffect(() => {
    if (!isTauriRuntime() || import.meta.env.DEV) return;

    let cancelled = false;

    const checkForUpdate = async () => {
      if (cancelled || checkingRef.current || updateRef.current) return;
      checkingRef.current = true;
      try {
        const { check } = await import('@tauri-apps/plugin-updater');
        const found = await check({ timeout: 30_000 });
        if (!found) return;

        if (
          cancelled ||
          updateRef.current ||
          dismissedVersionRef.current === found.version
        ) {
          await found.close();
          return;
        }

        updateRef.current = found;
        setUpdate(found);
        setPhase('available');
      } catch (err) {
        // Update checks are best-effort; offline or rate-limited checks stay silent.
        console.debug('[updater] Update check failed:', err);
      } finally {
        checkingRef.current = false;
      }
    };

    const initialTimer = window.setTimeout(() => {
      void checkForUpdate();
    }, INITIAL_CHECK_DELAY_MS);
    const interval = window.setInterval(() => {
      void checkForUpdate();
    }, CHECK_INTERVAL_MS);

    return () => {
      cancelled = true;
      window.clearTimeout(initialTimer);
      window.clearInterval(interval);
      const pending = updateRef.current;
      updateRef.current = null;
      if (pending) {
        void pending.close().catch(() => {
          // The resource may already be gone during shutdown.
        });
      }
    };
  }, []);

  const closePendingUpdate = () => {
    const pending = updateRef.current;
    updateRef.current = null;
    if (pending) {
      void pending.close().catch(() => {
        // Non-fatal: the update resource is being discarded.
      });
    }
  };

  const handleLater = () => {
    if (updateRef.current) {
      dismissedVersionRef.current = updateRef.current.version;
    }
    closePendingUpdate();
    setUpdate(null);
    setErrorMessage('');
    setPhase('idle');
  };

  const relaunchApp = async () => {
    const { relaunch } = await import('@tauri-apps/plugin-process');
    await relaunch();
  };

  const handleInstall = async () => {
    const pending = updateRef.current;
    if (!pending || phase === 'downloading' || phase === 'installing') return;

    setPhase('downloading');
    setErrorMessage('');
    setDownloadedBytes(0);
    setTotalBytes(null);

    try {
      await pending.downloadAndInstall((event) => {
        if (event.event === 'Started') {
          setTotalBytes(event.data.contentLength ?? null);
        } else if (event.event === 'Progress') {
          setDownloadedBytes((current) => current + event.data.chunkLength);
        } else if (event.event === 'Finished') {
          setPhase('installing');
        }
      });

      // On Windows the installer exits the app during install; on macOS/Linux we relaunch.
      updateRef.current = null;
      setPhase('restart');
      try {
        await relaunchApp();
      } catch (err) {
        console.debug('[updater] Automatic relaunch failed:', err);
        setErrorMessage('The update is installed. Restart Kanbit to finish.');
      }
    } catch (err) {
      const message =
        err instanceof Error && err.message
          ? err.message
          : 'Unable to install the update.';
      setErrorMessage(message);
      setPhase('error');
    }
  };

  const handleRestart = async () => {
    setErrorMessage('');
    try {
      await relaunchApp();
    } catch (err) {
      const message =
        err instanceof Error && err.message
          ? err.message
          : 'Unable to restart Kanbit.';
      setErrorMessage(message);
    }
  };

  if (!update || phase === 'idle') return null;

  const progressPercent =
    totalBytes && totalBytes > 0
      ? Math.min(100, Math.round((downloadedBytes / totalBytes) * 100))
      : null;
  const isBusy = phase === 'downloading' || phase === 'installing';
  const canDismiss = phase === 'available' || phase === 'error';

  let title = `Kanbit ${update.version} is available`;
  let description = 'Install the update and restart to get the latest improvements.';
  if (phase === 'downloading') {
    title = 'Downloading update…';
    description =
      totalBytes && totalBytes > 0
        ? `${formatMegabytes(downloadedBytes)} of ${formatMegabytes(totalBytes)}`
        : 'Preparing the update package…';
  } else if (phase === 'installing') {
    title = 'Installing update…';
    description = 'Kanbit will restart when installation finishes.';
  } else if (phase === 'restart') {
    title = 'Update installed';
    description = errorMessage || 'Restart Kanbit to finish the update.';
  } else if (phase === 'error') {
    title = 'Update failed';
    description = errorMessage || 'Kanbit could not install the update.';
  }

  const StatusIcon =
    phase === 'error'
      ? AlertTriangle
      : phase === 'restart'
        ? RefreshCw
        : isBusy
          ? Loader2
          : Download;

  return (
    <div
      data-testid="update-notice"
      className="pointer-events-none fixed inset-x-0 bottom-4 z-[70] flex justify-center px-4"
    >
      <div
        role={phase === 'error' ? 'alert' : 'status'}
        aria-live={phase === 'error' ? 'assertive' : 'polite'}
        aria-label="Kanbit update"
        className="pointer-events-auto flex w-full max-w-[460px] flex-col gap-3 rounded-xl border border-[var(--accent-border)] bg-[var(--bg-surface-elevated)] px-4 py-3.5 shadow-2xl"
      >
        <div className="flex items-start gap-3">
          <span
            className={[
              'mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg',
              phase === 'error'
                ? 'bg-[var(--status-closed)]/15 text-[var(--status-closed)]'
                : 'bg-[var(--accent-subtle)] text-[var(--accent-hover)]',
            ].join(' ')}
            aria-hidden="true"
          >
            <StatusIcon className={`h-4 w-4 ${isBusy ? 'animate-spin' : ''}`} />
          </span>

          <div className="min-w-0 flex-1">
            <p className="text-[13.5px] font-semibold leading-snug text-[var(--text-primary)]">
              {title}
            </p>
            <p className="mt-0.5 text-[12.5px] leading-snug text-[var(--text-muted)]">
              {description}
            </p>
            {phase === 'available' && update.body && (
              <p className="mt-1.5 text-[12px] leading-snug text-[var(--text-secondary)]">
                {update.body}
              </p>
            )}
          </div>

          {canDismiss && (
            <button
              type="button"
              onClick={handleLater}
              aria-label="Dismiss update notice"
              className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-[var(--text-muted)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>

        {isBusy && (
          <div
            className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--bg-canvas)]"
            role="progressbar"
            aria-label="Update download progress"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={progressPercent ?? undefined}
          >
            <div
              className={[
                'h-full rounded-full bg-[var(--accent)] transition-[width] duration-300',
                progressPercent === null ? 'w-1/3 animate-pulse' : '',
              ].join(' ')}
              style={progressPercent === null ? undefined : { width: `${progressPercent}%` }}
            />
          </div>
        )}

        <div className="flex items-center justify-end gap-2">
          {phase === 'available' && (
            <>
              <button
                type="button"
                onClick={handleLater}
                className="h-8 rounded-md px-3 text-[13px] text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]"
              >
                Later
              </button>
              <button
                type="button"
                onClick={() => void handleInstall()}
                className="inline-flex h-8 items-center gap-1.5 rounded-md bg-[var(--accent)] px-3.5 text-[13px] font-medium text-white hover:bg-[var(--accent-hover)]"
              >
                <Download className="h-3.5 w-3.5" aria-hidden="true" />
                Update &amp; restart
              </button>
            </>
          )}

          {phase === 'error' && (
            <>
              <button
                type="button"
                onClick={handleLater}
                className="h-8 rounded-md px-3 text-[13px] text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]"
              >
                Later
              </button>
              <button
                type="button"
                onClick={() => void handleInstall()}
                className="inline-flex h-8 items-center gap-1.5 rounded-md bg-[var(--accent)] px-3.5 text-[13px] font-medium text-white hover:bg-[var(--accent-hover)]"
              >
                <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                Retry
              </button>
            </>
          )}

          {phase === 'restart' && (
            <>
              <button
                type="button"
                onClick={() => void handleRestart()}
                className="inline-flex h-8 items-center gap-1.5 rounded-md bg-[var(--accent)] px-3.5 text-[13px] font-medium text-white hover:bg-[var(--accent-hover)]"
              >
                <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                Restart Kanbit
              </button>
            </>
          )}

          {isBusy && (
            <span className="text-[12px] text-[var(--text-muted)]">
              {phase === 'installing' ? 'Installing…' : 'Downloading…'}
            </span>
          )}
        </div>
      </div>
    </div>
  );
}
