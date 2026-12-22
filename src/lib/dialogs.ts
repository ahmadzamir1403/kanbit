// Modal roots can be portaled. Track mount order independently of DOM order.
const selector = '[role="dialog"][aria-modal="true"]';
const targets = 'button, input, select, textarea, a[href], [tabindex]';
const dialogs: HTMLElement[] = [];
const previous = new WeakMap<HTMLElement, HTMLElement>();

function tabbable(dialog: HTMLElement) {
  return Array.from(dialog.querySelectorAll<HTMLElement>(targets))
    .filter(el => el.tabIndex >= 0 && !el.matches(':disabled') && el.getClientRects().length);
}

function syncDialogs() {
  for (const dialog of [...dialogs].reverse()) {
    if (dialog.isConnected) continue;
    dialogs.splice(dialogs.indexOf(dialog), 1);
    previous.get(dialog)?.focus({ preventScroll: true });
  }
  for (const dialog of document.querySelectorAll<HTMLElement>(selector)) {
    if (dialogs.includes(dialog)) continue;
    dialogs.push(dialog);
    if (document.activeElement instanceof HTMLElement) previous.set(dialog, document.activeElement);
    if (!dialog.contains(document.activeElement)) tabbable(dialog)[0]?.focus({ preventScroll: true });
  }
}

export function installDialogs() {
  const observer = new MutationObserver(records => {
    if (dialogs.length || records.some(record => [...record.addedNodes].some(node =>
      node instanceof HTMLElement && (node.matches(selector) || node.querySelector(selector))
    ))) syncDialogs();
  });
  observer.observe(document.body, { childList: true, subtree: true });
  const onKey = (e: KeyboardEvent) => {
    const dialog = dialogs.at(-1);
    if (!dialog) return;
    if (e.key === 'Escape') {
      const close = dialog.querySelector<HTMLButtonElement>('[data-dismiss-dialog]');
      if (close) {
        e.preventDefault();
        e.stopImmediatePropagation();
        close.click();
      }
    } else if (e.key === 'Tab') {
      const items = tabbable(dialog);
      const index = items.indexOf(document.activeElement as HTMLElement);
      if (index < 0 || (e.shiftKey ? index === 0 : index === items.length - 1)) {
        e.preventDefault();
        (e.shiftKey ? items.at(-1) : items[0])?.focus();
      }
    }
  };
  window.addEventListener('keydown', onKey, true);
  return () => {
    observer.disconnect();
    window.removeEventListener('keydown', onKey, true);
  };
}
