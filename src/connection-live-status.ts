import type { SnapshotPayload, AutomaticDockStatusPayload } from "./backend";
export type Light = "ready" | "waiting" | "blocked";
export type LiveStatus = { phase: "checking" | "switching" | "complete"; connected: boolean; displayPending?: boolean; expiresAt: number; seconds: number; title: string; gpuName?: string; rows: {label: string; state: Light}[]; canSwitch: boolean;
  /** Last observed readiness and automatic-dock stages, as reported. Presentation only. */
  stage?: string; automaticStage?: string; detectionInterrupted?: boolean;
  /** Bounded recovery progress; never proof of GPU/link/display readiness. */
  recoveryStage?: "settling" | "started" | "trained" | "paused" };

function detectedGpuName(payload: SnapshotPayload | null, fresh: boolean): string | undefined {
  if (!fresh) return undefined;
  // Do not choose arbitrarily among external or unclassified devices.
  const candidates = payload?.snapshot.gpus?.filter(gpu => gpu.present && gpu.role !== "internal") ?? [];
  if (candidates.length !== 1 || candidates[0].role !== "external" || candidates[0].confidence !== "verified") return undefined;
  const raw = candidates[0].model_name;
  if (typeof raw !== "string" || raw.length > 128) return undefined;
  const name = raw.trim();
  return name && /^[\x20-\x7e]+$/.test(name) && !/^(unknown|n\/a|none)$/i.test(name) ? name : undefined;
}
// Only the categorical saved-TV search result is public. Display identity stays
// on the backend. Search state cannot complete a readiness check.
type ConnectionSnapshot = SnapshotPayload & {
  saved_tv?: {schema_version: number; searching: boolean; state: string; code: string};
};

function savedTvGuidance(saved: ConnectionSnapshot["saved_tv"]): string | undefined {
  if (saved?.schema_version !== 1 || saved.searching !== true) return;
  if (saved.state === "waiting" && saved.code === "saved_tv.awaiting_display") return "Waiting for saved TV";
  if (saved.state === "settled" && saved.code === "saved_tv.not_found") return "Saved TV not found · Check HDMI";
  if (saved.state === "unobservable") {
    if (saved.code === "saved_tv.display_scan_incomplete") return "TV scan incomplete";
    if (saved.code === "saved_tv.record_unreadable") return "Saved TV profile unavailable";
  }
  if ((saved.state === "waiting" || saved.state === "settled") && saved.code === "saved_tv.identity_contradicted")
    return "TV identity changed · Check HDMI";
}

export function connectionLiveStatus(payload: ConnectionSnapshot | null, automatic: AutomaticDockStatusPayload | null, journal: string | undefined, failed = false): LiveStatus {
  const c = payload?.connection_readiness;
  const connected = !!c && c.stage !== "disconnected";
  const snapshotAge = Date.now() - Date.parse(payload?.snapshot.observed_at ?? "");
  const fresh = !failed && Number.isFinite(snapshotAge) && snapshotAge >= -5000 && snapshotAge < 15000
    && typeof c?.checks_age_ms === "number" && c.checks_age_ms >= 0 && c.checks_age_ms < 15000;
  // The backend timeout remains an authorization boundary, not proof of a
  // failed cable/device. Later exact enumeration can start a fresh window.
  const blocked = fresh && ["link_training_failed", "action_required"].includes(c?.stage ?? "");
  const names = {gpu: "GPU and driver", link: "Connection link", hdmi: "TV HDMI detected", audio: "Audio recovery ready", session: "Display switching ready", idle: "No game running"};
  const rows = Object.entries(names).map(([key, label]) => ({label, state: (!fresh ? "waiting" : (key === "idle" ? payload?.snapshot.game_state === "idle" && c?.checks?.idle === true : c?.checks?.[key as keyof typeof names] === true) ? "ready" : blocked || key === "idle" && payload?.snapshot.game_state === "running" ? "blocked" : "waiting") as Light}));
  rows.push({label: "Previous result cleared", state: !fresh || !journal ? "waiting" : journal === "journal.idle" ? "ready" : "blocked"});
  const all = fresh && c?.stage === "ready_idle" && rows.every(row => row.state === "ready");
  // The automatic stage is read separately. An interrupted startup cannot
  // report success or start the popup's automatic dismissal timer.
  const dropped = c?.stage === "link_training_failed" && c.code === "connection.transport_dropped_before_pci";
  const needsRemoval = c?.stage === "action_required" && c.code === "connection.verified_absence_required";
  const detectionInterrupted = dropped || needsRemoval;
  const switching = fresh && !detectionInterrupted && automatic?.stage === "switching";
  const docked = fresh && !detectionInterrupted && automatic?.stage === "docked" && payload?.inference.mode === "docked_egpu";
  const recovery = automatic?.recovery;
  const recoveryDecision = recovery?.schema_version === 1 && recovery.enabled === true
    && typeof recovery.code === "string" && typeof recovery.decision_code === "string"
    ? recovery.decision_code : "";
  // Recovery only refines the pre-GPU presentation. It cannot claim that the
  // driver, link, display or audio became ready; those remain readiness facts.
  const beforeGpu = fresh && connected && c?.checks?.gpu !== true
    && ["waiting_for_pci", "transport_detected"].includes(c?.stage ?? "");
  const recoveryStage = !beforeGpu ? undefined
    : ["automatic_recovery.admission_inhibited", "link_recovery.transport_changed",
       "link_recovery.game_running", "link_recovery.game_unknown"].includes(recoveryDecision) ? "paused"
    : recoveryDecision === "automatic_recovery.settling" ? "settling"
    : recoveryDecision === "automatic_recovery.started" ? "started"
    : recoveryDecision === "link_recovery.trained" ? "trained"
    : undefined;
  const waiting: Record<string, string> = {waiting_for_pci: "Waiting for eGPU detection", transport_detected: "USB4 connected · Looking for eGPU", waiting_for_driver: "Waiting for GPU driver", waiting_for_link: "Waiting for connection link", waiting_for_hdmi: "Waiting for TV HDMI", ready_display_pending: "eGPU ready — waiting for TV HDMI", waiting_for_audio: "Checking audio recovery", waiting_for_session: "Waiting for display integration", game_running: "Close the game to continue", stabilizing: "Checking connection stability", timed_out: "Detection timed out — keep eGPU connected", link_training_failed: "Connection link needs attention", action_required: "Connection needs attention"};
  const age = c?.window_age_ms;
  const waitingStage = ["timed_out", "waiting_for_pci", "transport_detected", "waiting_for_driver", "waiting_for_link", "waiting_for_hdmi", "waiting_for_audio", "waiting_for_session", "stabilizing"].includes(c?.stage ?? "");
  const delayMessage = waitingStage && typeof age === "number" && Number.isFinite(age)
    ? age >= 300000 ? "Connection hasn’t completed—troubleshooting needed"
      : age >= 120000 ? "Taking longer than expected—still checking" : undefined
    : undefined;
  const setupRequired = fresh && c?.stage === "action_required"
    && c.code === "connection.session_integration_unprepared";
  const sessionUnavailable = fresh && c?.stage === "waiting_for_session"
    && c.code === "connection.session_unavailable";
  const blockerDetail = dropped ? "USB4 interrupted · Recovery paused"
    : needsRemoval ? "Recovery paused · Check eGPU diagnostics"
    : setupRequired ? "Display setup required — open Re-Gear Diagnostics"
    : blocked ? waiting[c?.stage ?? ""]
    : payload?.snapshot.game_state === "running" ? "Close the game to continue"
    : journal && journal !== "journal.idle" ? "Previous result needs acknowledgement"
    : sessionUnavailable ? "Waiting for Gaming Mode"
    : undefined;
  const tvGuidance = fresh && (c?.stage === "ready_display_pending" || c?.stage === "waiting_for_hdmi")
    && c.checks?.gpu === true && c.checks.link === true && c.checks.hdmi === false
    ? savedTvGuidance(payload?.saved_tv) : undefined;
  const detail = blockerDetail ?? tvGuidance
    ?? delayMessage ?? (c?.stage === "timed_out" ? "Taking longer than expected—still checking" : waiting[c?.stage ?? ""]);
  const recoveryTitle = recoveryStage === "paused" ? "Recovery paused"
    : recoveryStage === "settling" ? "Preparing eGPU link recovery"
    : recoveryStage === "started" ? "Recovering eGPU link"
    : recoveryStage === "trained" ? "eGPU link recovered — waiting for GPU" : undefined;
  return {phase: docked ? "complete" : switching ? "switching" : "checking", connected, displayPending: fresh && c?.stage === "ready_display_pending", expiresAt: fresh ? Date.now() + Math.max(0, 15000 - Math.max(snapshotAge, c?.checks_age_ms ?? 15000)) : 0, seconds: Math.floor((c?.window_age_ms ?? 0) / 1000), rows,
    title: !fresh ? "Waiting for a fresh status update" : switching ? "Switching to TV — checking picture and audio" : docked ? "TV transition reported complete" : all ? automatic?.enabled ? "Ready — waiting for automatic switch" : "Ready to switch to TV" : blockerDetail ?? recoveryTitle ?? detail ?? "Checking connection readiness",
    detectionInterrupted,
    gpuName: connected && c?.checks?.gpu === true ? detectedGpuName(payload, fresh) : undefined,
    canSwitch: all && automatic?.enabled === false,
    stage: typeof c?.stage === "string" ? c.stage : undefined,
    automaticStage: typeof automatic?.stage === "string" ? automatic.stage : undefined,
    recoveryStage};
}
export function createLiveStatusStore() {
  let value: LiveStatus = {phase:"checking",connected:false,expiresAt:0,seconds:0,title:"Checking connection",rows:[],canSwitch:false};
  const listeners = new Set<() => void>();
  return {get: () => value, set(next: LiveStatus) { value = next; for (const listener of listeners) listener(); }, subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; }};
}
