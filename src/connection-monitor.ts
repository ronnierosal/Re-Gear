import { connectionLiveStatus, createLiveStatusStore } from "./connection-live-status";
import type { SnapshotPayload, AutomaticDockStatusPayload } from "./backend";

type Reading = {payload: SnapshotPayload; automatic: AutomaticDockStatusPayload; journal: string};
type Modal = {Close(): void};
type PresentationReceipt = {active(): boolean; begin(): void; clear(): void};
type Dependencies = {
  read(): Promise<Reading>;
  show(store: ReturnType<typeof createLiveStatusStore>, switchTv: (() => void) | undefined, closed: () => void): Modal;
  schedule?: (callback: () => void, delay: number) => ReturnType<typeof setTimeout>;
  cancel?: (timer: ReturnType<typeof setTimeout>) => void;
  presentation?: PresentationReceipt;
};

const PRESENTATION_KEY = "regear.connection-popup.v1";
const PRESENTATION_TTL_MS = 30_000;
export function createConnectionPresentationReceipt(
  storage: Pick<Storage, "getItem" | "setItem" | "removeItem"> | undefined,
  now: () => number = Date.now,
): PresentationReceipt {
  return {
    active() {
      try {
        const raw = storage?.getItem(PRESENTATION_KEY) ?? "";
        const match = /^v1:(\d+)$/.exec(raw);
        const expiresAt = match ? Number(match[1]) : 0;
        const remaining = expiresAt - now();
        if (!Number.isSafeInteger(expiresAt) || !(remaining > 0 && remaining <= PRESENTATION_TTL_MS)) {
          if (raw) storage?.removeItem(PRESENTATION_KEY);
          return false;
        }
        return true;
      } catch { return false; }
    },
    begin() {
      try { storage?.setItem(PRESENTATION_KEY, `v1:${now() + PRESENTATION_TTL_MS}`); }
      catch { /* Remount presentation is optional; connection remains active. */ }
    },
    clear() {
      try { storage?.removeItem(PRESENTATION_KEY); }
      catch { /* Remount presentation is optional; connection remains active. */ }
    },
  };
}

// Owned by the plugin, never by the Quick Access content mount. The first
// successful sample establishes a baseline; an already attached GPU is not
// a new physical connection. Missing/stale reads cannot rearm the popup.
export function startConnectionMonitor(deps: Dependencies) {
  const store = createLiveStatusStore();
  const schedule = deps.schedule ?? setTimeout;
  const cancel = deps.cancel ?? clearTimeout;
  let previous: boolean | undefined;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let modal: Modal | null = null;
  let generation = 0;
  const closeSurface = () => {
    // Invalidate before Close, which may call back synchronously or after a remount.
    generation++;
    const previousModal = modal;
    modal = null;
    previousModal?.Close();
  };
  const retire = () => { deps.presentation?.clear(); closeSurface(); };
  const open = (switchTv?: () => void) => {
    if (stopped || modal) return;
    const owner = ++generation;
    const shown = deps.show(store, switchTv, () => {
      if (owner !== generation) return;
      generation++;
      modal = null;
      deps.presentation?.clear();
    });
    if (generation === owner) modal = shown;
  };
  const poll = async () => {
    let delay = 1000;
    try {
      const {payload, automatic, journal} = await deps.read();
      if (stopped) return;
      const status = connectionLiveStatus(payload, automatic, journal);
      store.set(status);
      // The snapshot and the readiness scan have independent timestamps.
      // Publish stale status, but only a current pair may change popup lifetime.
      if (status.stage && Date.now() < status.expiresAt) {
        const attached = status.connected;
        const newConnection = previous === false && attached;
        const restorePresentation = previous === undefined && attached
          && deps.presentation?.active() === true;
        previous = attached;
        if (!attached) {
          retire();
          // Keep the normal cadence on discovery, stale data and automatic docking.
          // Detached gameplay has no active connection progress to animate.
          const c = payload.connection_readiness;
          if (c?.code === "connection.disconnected" && c.poll_after_ms >= 2000
              && payload.snapshot.game_state === "running" && automatic.enabled === false) {
            delay = 2000;
          }
        }
        else if (restorePresentation && payload.snapshot.game_state === "idle") open();
        else if (newConnection && payload.snapshot.game_state === "idle"
          && payload.inference.mode !== "docked_egpu") {
          deps.presentation?.begin();
          open();
        }
      }
    } catch {
      if (!stopped) store.set({...store.get(), expiresAt: 0, canSwitch: false});
    } finally {
      // One in-flight read, no overlapping polling or new hardware mutation.
      if (!stopped) timer = schedule(() => void poll(), delay);
    }
  };
  void poll();
  return {store, open, stop() { stopped = true; if (timer !== undefined) cancel(timer); closeSurface(); }};
}
