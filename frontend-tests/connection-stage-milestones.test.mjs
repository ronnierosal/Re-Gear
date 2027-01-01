import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import ts from "typescript";

const read = file => readFileSync(new URL("../src/" + file, import.meta.url), "utf8");
const compile = file => ts.transpileModule(read(file), {compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ES2022}}).outputText;
const url = text => "data:text/javascript;base64," + Buffer.from(text).toString("base64");
const {connectionMilestones: milestones, connectionProgressViewModel: view, MILESTONE_LABELS, SLOW_NOTICE_SECONDS} = await import(url(compile("connection-progress-model.ts")));
const {connectionLiveStatus} = await import(url(compile("connection-live-status.ts")));

const NOW = 1_000;
const status = (stage, extra = {}) => ({phase:"checking", connected:true, expiresAt:NOW + 10_000, seconds:5,
  title:"Checking connection readiness", rows:[{label:"No game running", state:"ready"}], canSwitch:false, stage, ...extra});
const states = m => m.steps.map(step => step.state);

test("five milestones use the approved labels", () => {
  assert.deepEqual([...MILESTONE_LABELS], ["Detect eGPU", "Load GPU driver", "Verify connection", "Find TV", "Prepare and switch display"]);
});

test("every documented readiness stage maps conservatively", () => {
  const expected = {
    waiting_for_pci: 0, transport_detected: 0, waiting_for_driver: 1, waiting_for_link: 2,
    waiting_for_hdmi: 3, ready_display_pending: 3, waiting_for_audio: 4, waiting_for_session: 4, stabilizing: 4,
  };
  for (const [stage, active] of Object.entries(expected)) {
    const m = milestones(status(stage), NOW);
    assert.equal(m.activeStep, active, stage);
    assert.deepEqual(states(m), MILESTONE_LABELS.map((_, i) => i < active ? "done" : i === active ? "active" : "pending"), stage);
    assert.equal(m.complete, false, stage);
    assert.match(m.currentDetail, new RegExp(`^Step ${active + 1} of 5 · `), stage);
  }
});

test("stabilizing is final preparation, never link verification", () => {
  const m = milestones(status("stabilizing", {title:"Checking connection stability"}), NOW);
  assert.equal(m.activeStep, 4);
  assert.equal(m.steps[2].state, "done");
  assert.equal(m.currentDetail, "Step 5 of 5 · Checking connection");
});

test("final preparation keeps the exact current reason", () => {
  assert.equal(milestones(status("waiting_for_audio", {title:"Checking audio recovery"}), NOW).currentDetail, "Step 5 of 5 · Checking audio");
  assert.equal(milestones(status("waiting_for_session", {title:"Waiting for Gaming Mode"}), NOW).currentDetail, "Step 5 of 5 · Waiting for Gaming Mode");
});

test("unmapped stages stay unknown and never advance a milestone", () => {
  for (const stage of ["some_future_stage", "timed_out", "", undefined]) {
    const m = milestones(status(stage, {title:"Detection timed out — keep eGPU connected"}), NOW);
    assert.equal(m.activeStep, -1, String(stage));
    assert.ok(m.steps.every(step => step.state === "pending"), String(stage));
    assert.equal(m.currentDetail, "Detection timed out — keep eGPU connected");
  }
});

test("automatic switching activates step five without claiming completion", () => {
  const m = milestones(status("ready_idle", {phase:"switching", automaticStage:"switching"}), NOW);
  assert.equal(m.activeStep, 4);
  assert.equal(m.headline, "Switching to TV");
  assert.equal(m.steps[4].state, "active");
  assert.equal(m.complete, false);
});

test("completion requires the fresh docked + docked_egpu phase", () => {
  const done = milestones(status("ready_idle", {phase:"complete", automaticStage:"docked"}), NOW);
  assert.equal(done.complete, true);
  assert.equal(done.headline, "Connected to TV");
  assert.ok(done.steps.every(step => step.state === "done"));
  // automatic docked alone is not completion: connectionLiveStatus only reports
  // phase "complete" with docked_egpu inference.
  const observed = new Date(Date.now()).toISOString();
  const live = connectionLiveStatus({snapshot:{observed_at:observed, game_state:"idle"}, inference:{mode:"portable"},
    connection_readiness:{stage:"ready_idle", checks_age_ms:0, checks:{}}}, {stage:"docked", enabled:true}, "journal.idle");
  assert.equal(live.phase, "checking");
  assert.equal(milestones(live).complete, false);
  // Expired evidence cannot stay complete.
  assert.equal(milestones(status("ready_idle", {phase:"complete"}), NOW + 20_000).complete, false);
});

test("stale evidence is historical: grey, no current-green claim, no advance", () => {
  const m = milestones(status("waiting_for_link"), NOW + 20_000);
  assert.equal(m.stale, true);
  assert.equal(m.headline, "Waiting for a fresh update");
  assert.equal(m.currentDetail, "Last observed: Verify connection");
  assert.deepEqual(states(m), ["stale", "stale", "stale", "pending", "pending"]);
  assert.ok(!m.steps.some(step => step.state === "done" || step.state === "active"));
  assert.equal(m.slowNotice, undefined);
  const complete = milestones(status("ready_idle", {phase:"complete"}), NOW + 20_000);
  assert.ok(!complete.steps.some(step => step.state === "done"));
});

test("blocked stages keep their truthful backend reason", () => {
  const link = milestones(status("link_training_failed", {title:"Connection link needs attention"}), NOW);
  assert.equal(link.attention, true);
  assert.equal(link.headline, "Action required");
  assert.equal(link.steps[2].state, "attention");
  assert.equal(link.currentDetail, "Step 3 of 5 · Connection link needs attention");
  const setup = milestones(status("action_required", {title:"Display setup required — open Re-Gear Diagnostics"}), NOW);
  assert.equal(setup.attention, true);
  assert.equal(setup.activeStep, -1);
  assert.equal(setup.currentDetail, "Display setup required — open Re-Gear Diagnostics");
  const game = milestones(status("waiting_for_session", {title:"Close the game to continue", rows:[{label:"No game running", state:"blocked"}]}), NOW);
  assert.equal(game.attention, true);
  assert.equal(game.currentDetail, "Step 5 of 5 · Close the game to continue");
  assert.equal(game.headline, "Action required");
  assert.equal(game.steps[4].state, "attention", "a blocked prerequisite never renders as active progress");
  assert.ok(!game.steps.some(step => step.state === "active"));
  const model = read("connection-progress-model.ts");
  assert.doesNotMatch(model, /"Close the game to continue"/, "attention copy comes from the backend-derived title");
});

test("the 30-second notice is presentation-only and suppressed where it would mislead", () => {
  assert.equal(SLOW_NOTICE_SECONDS, 30);
  assert.equal(milestones(status("waiting_for_driver", {seconds:29}), NOW).slowNotice, undefined);
  const slow = milestones(status("waiting_for_driver", {seconds:30}), NOW);
  assert.equal(slow.slowNotice, "Slower than usual · Keep the eGPU connected");
  assert.equal(slow.activeStep, 1, "the notice never changes milestones");
  assert.equal(milestones(status("waiting_for_hdmi", {seconds:90, displayPending:true}), NOW).slowNotice, undefined);
  assert.equal(milestones(status("link_training_failed", {seconds:90}), NOW).slowNotice, undefined);
  assert.equal(milestones(status("ready_idle", {seconds:90, phase:"complete"}), NOW).slowNotice, undefined);
  // The longer troubleshooting evidence in Details is unchanged.
  assert.match(view({...status("waiting_for_driver", {seconds:60}), rows:[{label:"GPU and driver", state:"waiting"}]}, NOW).delayNotice, /Taking longer than expected/);
});

test("progress is milestone-based and never derived from elapsed time", () => {
  const early = milestones(status("waiting_for_link", {seconds:1}), NOW);
  const late = milestones(status("waiting_for_link", {seconds:250}), NOW);
  assert.deepEqual(states(early), states(late));
  const model = read("connection-progress-model.ts");
  assert.doesNotMatch(model, /usually|~9|nine seconds/i);
});

test("live status exposes observed stages without changing its runtime meaning", () => {
  const observed = new Date(Date.now()).toISOString();
  const live = connectionLiveStatus({snapshot:{observed_at:observed, game_state:"idle"}, inference:{mode:"portable"},
    connection_readiness:{stage:"waiting_for_link", checks_age_ms:0, checks:{}}}, {stage:"switching", enabled:true}, "journal.idle");
  assert.equal(live.stage, "waiting_for_link");
  assert.equal(live.automaticStage, "switching");
  assert.equal(live.phase, "switching");
  assert.equal(connectionLiveStatus(null, null, undefined).stage, undefined);
});

test("overlay keeps B Hide, Y Details, full diagnostics and no new timers or I/O", () => {
  const overlay = read("connection-progress-overlay.tsx");
  assert.match(overlay, /<DialogButton onClick=\{props\.onHide\}><span className="rg-key">B<\/span> Hide<\/DialogButton>/);
  assert.match(overlay, /<DialogButton onClick=\{toggleDetails\}><span className="rg-key">Y<\/span> Details<\/DialogButton>/);
  assert.match(overlay, /<details ref=\{details\} className="rg-connection-details">/);
  assert.match(overlay, /props\.rows\.map\(row=><div key=\{row\.key\} className="rg-popup-row">/);
  for (const file of ["connection-progress-overlay.tsx", "connection-progress-model.ts"]) {
    assert.doesNotMatch(read(file), /setInterval|setTimeout|fetch\(|callable|getSnapshot|from "\.\/backend"|<button/, file);
  }
});

test("completed-state quiet dismissal and store-owned polling are unchanged", () => {
  const panel = read("connection-live-panel.tsx");
  assert.match(panel, /timer = setTimeout\(finish, 3500\)/);
  const monitor = read("connection-monitor.ts");
  assert.equal((monitor.match(/schedule\(/g) ?? []).length, 1, "one poll loop");
  assert.match(monitor, /schedule\(\(\) => void poll\(\), delay\)/);
});

test("reduced motion removes shimmer and pulse; stale removes all motion", () => {
  const css = read("connection-panel-style.ts");
  assert.match(css, /@media\(prefers-reduced-motion:reduce\)\{\.rg-milestone-segment,\.rg-milestone-dot,\.rg-live-dot\{animation:none!important\}\}/);
  assert.match(css, /\.rg-popup:has\(\.rg-milestones\[data-stale=true\]\) \.rg-popup-state-icon/);
  assert.match(css, /\.rg-milestone-segment\[data-state=done\]\{background:#87da91\}/);
  assert.doesNotMatch(css, /\.rg-milestone-segment\[data-state=(done|stale|pending)\][^}]*animation/);
});

test("GPU name still comes only from verified, unambiguous evidence", () => {
  const model = read("connection-progress-model.ts");
  assert.doesNotMatch(model, /model_name|gpus/);
  const observed = new Date(Date.now()).toISOString();
  const base = {snapshot:{observed_at:observed, game_state:"idle", gpus:[
    {present:true, role:"external", confidence:"verified", model_name:"Example GPU"},
    {present:true, role:"unknown", confidence:"verified", model_name:"Other GPU"}]}, inference:{mode:"portable"},
    connection_readiness:{stage:"waiting_for_driver", checks_age_ms:0, checks:{}}};
  assert.equal(connectionLiveStatus(base, null, "journal.idle").gpuName, undefined);
});

test("a retained previous result blocks as attention with the backend reason", () => {
  const journal = milestones(status("waiting_for_hdmi", {title:"Previous result needs acknowledgement",
    rows:[{label:"No game running", state:"ready"}, {label:"Previous result cleared", state:"blocked"}]}), NOW);
  assert.equal(journal.attention, true);
  assert.equal(journal.headline, "Action required");
  assert.equal(journal.steps[3].state, "attention");
  assert.ok(!journal.steps.some(step => step.state === "active"));
  assert.equal(journal.currentDetail, "Step 4 of 5 · Previous result needs acknowledgement");
  assert.equal(journal.slowNotice, undefined);
  // The live status path produces that blocked row from a retained journal.
  const observed = new Date(Date.now()).toISOString();
  const live = connectionLiveStatus({snapshot:{observed_at:observed, game_state:"idle"}, inference:{mode:"portable"},
    connection_readiness:{stage:"waiting_for_hdmi", checks_age_ms:0, checks:{}}}, {enabled:true}, "journal.failed");
  assert.equal(milestones(live).attention, true);
  assert.equal(milestones(live).headline, "Action required");
});

test("an unknown stage with a blocked prerequisite is attention without a milestone claim", () => {
  const m = milestones(status("some_future_stage", {title:"Close the game to continue", rows:[{label:"No game running", state:"blocked"}]}), NOW);
  assert.equal(m.attention, true);
  assert.equal(m.activeStep, -1);
  assert.ok(m.steps.every(step => step.state === "pending"));
});

test("stale progress keeps the observed count for assistive technology", () => {
  const m = milestones(status("waiting_for_audio"), NOW + 20_000);
  assert.equal(m.stale, true);
  assert.equal(m.observedDone, 4);
  assert.equal(m.currentDetail, "Last observed: Prepare and switch display");
  assert.equal(milestones(status("waiting_for_link"), NOW).observedDone, 2);
  assert.equal(milestones(status("ready_idle", {phase:"complete"}), NOW).observedDone, 5);
  assert.equal(milestones(status("some_future_stage"), NOW).observedDone, 0);
  assert.equal(m.progressText, "Status stale. Last observed at step 5 of 5: Prepare and switch display");
  const tv = milestones(status("waiting_for_hdmi"), NOW + 20_000);
  assert.equal(tv.observedDone, 3);
  assert.equal(tv.progressText, "Status stale. Last observed at step 4 of 5: Find TV");
  assert.doesNotMatch(tv.progressText, /confirmed|current/i);
  assert.equal(milestones(status("some_future_stage"), NOW + 20_000).progressText, "Status stale. No milestone observed");
  assert.equal(milestones(status("waiting_for_link"), NOW).progressText, milestones(status("waiting_for_link"), NOW).currentDetail);
  const overlay = read("connection-progress-overlay.tsx");
  assert.match(overlay, /aria-valuenow=\{m\.observedDone\} aria-valuetext=\{m\.progressText\}/);
});

test("attention stops active progress animation in the rendered overlay", () => {
  const css = read("connection-panel-style.ts");
  // Only the active state animates a segment or dot; attention has no animation rule.
  assert.match(css, /\.rg-milestone-segment\[data-state=active\]\{[^}]*animation:/);
  assert.match(css, /\.rg-milestone\[data-state=active\] \.rg-milestone-dot\{[^}]*animation:/);
  assert.doesNotMatch(css, /data-state=attention\][^{]*\{[^}]*animation/);
  const overlay = read("connection-progress-overlay.tsx");
  assert.match(overlay, /data-active=\{!m\.stale && !m\.attention && !gpuReady/);
  assert.match(overlay, /data-active=\{!m\.stale && !m\.attention && !done && tvFound\}/);
  for (const m of [
    milestones(status("waiting_for_session", {title:"Close the game to continue", rows:[{label:"No game running", state:"blocked"}]}), NOW),
    milestones(status("waiting_for_link", {title:"Previous result needs acknowledgement", rows:[{label:"Previous result cleared", state:"blocked"}]}), NOW),
  ]) {
    assert.equal(m.attention, true);
    assert.ok(!m.steps.some(step => step.state === "active"), "no milestone is in the animated active state");
    assert.ok(m.steps.some(step => step.state === "attention"));
  }
});

test("the real game_running stage is final preparation and shows attention on step five", () => {
  const m = milestones(status("game_running", {title:"Close the game to continue", rows:[{label:"No game running", state:"blocked"}]}), NOW);
  assert.equal(m.activeStep, 4);
  assert.equal(m.attention, true);
  assert.equal(m.headline, "Action required");
  assert.deepEqual(states(m), ["done", "done", "done", "done", "attention"]);
  assert.equal(m.currentDetail, "Step 5 of 5 · Close the game to continue");
  // Through the live status path as the backend reports it.
  const observed = new Date(Date.now()).toISOString();
  const live = connectionLiveStatus({snapshot:{observed_at:observed, game_state:"running"}, inference:{mode:"portable"},
    connection_readiness:{stage:"game_running", checks_age_ms:0, checks:{gpu:true, link:true, hdmi:true, audio:true, session:true}}}, {enabled:true}, "journal.idle");
  const fromLive = milestones(live);
  assert.equal(fromLive.activeStep, 4);
  assert.equal(fromLive.steps[4].state, "attention");
  assert.equal(fromLive.currentDetail, "Step 5 of 5 · Close the game to continue");
});

test("action_required keeps no milestone claim because it also covers earlier states", () => {
  const m = milestones(status("action_required", {title:"Connection needs attention"}), NOW);
  assert.equal(m.activeStep, -1);
  assert.ok(m.steps.every(step => step.state === "pending"));
  assert.equal(m.attention, true);
});

test("USB4 transport, PCI wait and link recovery stay at detection until enumeration", () => {
  const p = {snapshot:{observed_at:new Date().toISOString(), game_state:"idle", gpus:[]},
    inference:{mode:"portable"}, connection_readiness:{stage:"transport_detected",
      code:"connection.waiting_for_pci", checks_age_ms:0, checks:{gpu:false, link:false, idle:true}}};
  const recovery = {schema_version:1, enabled:true, code:"automatic_recovery.enabled",
    decision_code:"automatic_recovery.transport_unresolved"};
  const read = () => connectionLiveStatus(p, {enabled:true, stage:"observing", recovery}, "journal.idle");
  for (const stage of ["transport_detected", "waiting_for_pci"]) {
    p.connection_readiness.stage = stage;
    for (const code of ["automatic_recovery.transport_unresolved", "automatic_recovery.settling",
      "automatic_recovery.started", "link_recovery.trained"]) {
      recovery.decision_code = code;
      const live = read();
      const model = view(live);
      assert.equal(model.milestones.activeStep, 0);
      assert.equal(model.milestones.observedDone, 0);
      assert.equal(model.deviceLabel, "Looking for eGPU");
      assert.doesNotMatch(live.title, /eGPU detected|GPU driver/i);
      assert.equal(live.canSwitch, false);
    }
  }
  p.connection_readiness.stage = "waiting_for_driver";
  assert.equal(view(read()).milestones.activeStep, 1);
  assert.equal(read().title, "Waiting for GPU driver");
  p.connection_readiness.stage = "waiting_for_link";
  p.connection_readiness.checks.gpu = true;
  assert.equal(view(read()).deviceLabel, "eGPU detected");
  assert.equal(view(read()).milestones.activeStep, 2);
});

test("interrupted startup explains the pause without claiming GPU detection", () => {
  for (const [stage, code] of [["link_training_failed", "connection.transport_dropped_before_pci"],
      ["action_required", "connection.verified_absence_required"]]) {
    const p = {snapshot:{observed_at:new Date().toISOString(), game_state:"idle"},
      inference:{mode:"portable"}, connection_readiness:{stage, code, checks_age_ms:0, checks:{gpu:false}}};
    for (const automaticStage of ["observing", "switching", "docked"]) {
      // Readiness, inference and automatic docking come from separate reads.
      p.inference.mode = automaticStage === "docked" ? "docked_egpu" : "portable";
      const automatic = {enabled:true, stage:automaticStage};
      const current = connectionLiveStatus(p, automatic, "journal.idle");
      const progress = view(current);
      assert.equal(current.phase, "checking", stage + " / " + automaticStage);
      assert.equal(progress.milestones.complete, false);
      assert.equal(progress.milestones.observedDone, 0);
      assert.match(progress.milestones.currentDetail, /Step 1 of 5 · (USB4 interrupted|Recovery paused)/);
      assert.equal(current.canSwitch, false);
    }
    const live = connectionLiveStatus(p, {enabled:false}, "journal.idle");
    const model = view(live);
    assert.equal(model.milestones.attention, true);
    assert.equal(model.milestones.observedDone, 0);
    assert.match(model.detail, /USB4|recovery paused/i);
    assert.doesNotMatch(model.deviceLabel, /detected/i);
    assert.equal(live.canSwitch, false);
    p.connection_readiness.checks_age_ms = 15000;
    assert.equal(view(connectionLiveStatus(p, null, "journal.idle")).deviceLabel, "eGPU status unavailable");
  }
});

test("a late refusal pauses recovery without inventing a current game or a failed link", () => {
  const p = {snapshot:{observed_at:new Date().toISOString(), game_state:"idle"},
    inference:{mode:"portable"}, connection_readiness:{stage:"waiting_for_pci", window_age_ms:65000,
      checks_age_ms:0, checks:{gpu:false, idle:true}}};
  const recovery = {schema_version:1, enabled:true, code:"automatic_recovery.enabled", decision_code:""};
  const read = () => connectionLiveStatus(p, {enabled:true, stage:"observing", recovery}, "journal.idle");
  for (const code of ["automatic_recovery.admission_inhibited", "link_recovery.game_running",
      "link_recovery.game_unknown", "link_recovery.transport_changed"]) {
    recovery.decision_code = code;
    const current = read(), model = view(current);
    assert.equal(model.detail, "Recovery paused");
    assert.equal(model.milestones.currentDetail, "Step 1 of 5 · Recovery paused");
    assert.equal(model.milestones.slowNotice, undefined);
    assert.equal(model.delayNotice, undefined);
    assert.equal(current.canSwitch, false);
    assert.equal(current.detectionInterrupted, false);
  }
  p.snapshot.game_state = "running";
  assert.equal(read().title, "Close the game to continue");
  p.snapshot.game_state = "idle";
  p.connection_readiness.checks_age_ms = 15000;
  assert.equal(view(read()).detail, "Refreshing status");
  p.connection_readiness.checks_age_ms = 0;
  p.connection_readiness.stage = "waiting_for_driver";
  assert.equal(read().title, "Waiting for GPU driver");
  p.connection_readiness.stage = "waiting_for_pci";
  recovery.enabled = false;
  assert.equal(read().title, "Waiting for eGPU detection");
});
