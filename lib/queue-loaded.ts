/** "Your queued recipe loaded" detection, deduped per baker/device.
 *
 * The client polls /api/extractor; each poll hands this the baker's
 * own queue items plus the persisted state from localStorage. A
 * recipe notifies exactly once: when it is first seen done after
 * having been pending/processing (or after the baseline, if it was
 * queued on another device and finished before this one saw it).
 * The very first poll only records a baseline — recipes that were
 * already done before this feature existed never pop up. */

export interface QueueItemLike {
  id: string;
  status: string;
  resultRecipe?: { id?: number; title?: string } | null;
}

export interface QueueLoadedState {
  initialized: boolean;
  statuses: Record<string, string>;
  notified: string[];
}

export const emptyQueueLoadedState = (): QueueLoadedState =>
  ({ initialized: false, statuses: {}, notified: [] });

export function parseQueueLoadedState(raw: string | null): QueueLoadedState {
  try {
    const p = raw ? JSON.parse(raw) : null;
    if (!p || typeof p !== "object") return emptyQueueLoadedState();
    return {
      initialized: p.initialized === true,
      statuses: p.statuses && typeof p.statuses === "object" ? p.statuses : {},
      notified: Array.isArray(p.notified) ? p.notified.filter((x: unknown) => typeof x === "string") : [],
    };
  } catch { return emptyQueueLoadedState(); }
}

const CAP = 300;

export function newlyLoaded(
  prev: QueueLoadedState, items: QueueItemLike[],
): { loaded: QueueItemLike[]; next: QueueLoadedState } {
  const notified = new Set(prev.notified);
  const loaded: QueueItemLike[] = [];
  if (prev.initialized) {
    for (const item of items) {
      if (item.status !== "done" || notified.has(item.id)) continue;
      const before = prev.statuses[item.id];
      // Transition from waiting, or first sight after the baseline
      // (queued elsewhere, finished before this device polled).
      if (before === undefined || before === "pending" || before === "processing") {
        loaded.push(item);
        notified.add(item.id);
      }
    }
  }
  // Baseline / refresh: remember current statuses, prune rows the
  // server no longer returns, cap the notified list.
  const statuses: Record<string, string> = {};
  for (const item of items) statuses[item.id] = item.status;
  return {
    loaded,
    next: {
      initialized: true,
      statuses,
      notified: [...notified].slice(-CAP),
    },
  };
}

export function loadedToastMessage(loaded: QueueItemLike[]): string {
  const title = loaded[0]?.resultRecipe?.title?.trim();
  if (loaded.length === 1)
    return title ? `Loaded: ${title} is in your book.` : "Your queued recipe loaded — it is in your book.";
  return title
    ? `${loaded.length} queued recipes loaded, including ${title}.`
    : `${loaded.length} queued recipes loaded — they are in your book.`;
}
