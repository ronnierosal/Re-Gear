import type { RuntimeDetailSource, RuntimeDetailState } from "./runtime-detail-source";

type MenuState = {
  displayAction: Pick<RuntimeDetailState["displayAction"], "target" | "available" | "reason">;
  shutdown?: Pick<NonNullable<RuntimeDetailState["shutdown"]>, "available" | "pending" | "reason">;
};

/**
 * A menu needs action labels and availability, never a previous request callback.
 * Keep detail nodes, progress messages and dispatch on the live runtime source.
 */
export function createRuntimeMenuSource(source: Pick<RuntimeDetailSource, "read" | "subscribe">) {
  let snapshot: MenuState | null = null;

  function read(): MenuState | null {
    const state = source.read();
    if (!state) {
      snapshot = null;
      return null;
    }
    const { displayAction, shutdown } = state;
    if (snapshot &&
        snapshot.displayAction.target === displayAction.target &&
        snapshot.displayAction.available === displayAction.available &&
        snapshot.displayAction.reason === displayAction.reason &&
        snapshot.shutdown?.available === shutdown?.available &&
        snapshot.shutdown?.pending === shutdown?.pending &&
        snapshot.shutdown?.reason === shutdown?.reason) {
      return snapshot;
    }
    const { target, available, reason } = displayAction;
    snapshot = {
      displayAction: { target, available, reason },
      shutdown: shutdown && {
        available: shutdown.available, pending: shutdown.pending, reason: shutdown.reason,
      },
    };
    return snapshot;
  }

  function subscribe(listener: () => void) {
    // Keep the last delivery per listener. A render or another listener may
    // have read the new snapshot before this subscription runs.
    let previous = read();
    return source.subscribe(() => {
      const next = read();
      if (previous === next) return;
      previous = next;
      listener();
    });
  }

  return { read, subscribe };
}
